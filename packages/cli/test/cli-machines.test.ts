// `superego machines` and `-m`, end to end (harness.ts): another machine's daemon reached through a command, what each
// runs and updating it, and one that never answers.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { CLI, home, starting, superego, superegoJson, until, useHome } from './harness.ts'

describe('superego', () => {
  useHome({ machines: ['second', 'third'] })

  const secondVia = () => `SUPEREGO_HOME='${join(home, 'second')}' SUPEREGO_MODEL=faux '${process.execPath}' '${CLI}' connect --start`
  const notesDir = () => join(home, 'second', 'user-extensions', 'notes')
  beforeAll(() => {
    // An extension installed there with a UI half (INSTALLED_UIS): present before `second`'s daemon starts.
    mkdirSync(notesDir(), { recursive: true })
    writeFileSync(join(notesDir(), 'ui.tsx'), `export default { name: 'notes', setup() {} }\n`)
  })

  it('manages machines and works on them with -m', async () => {
    // A thread of this computer's, unread.
    const here = await superegoJson(['start', home, '-p', 'over here'])
    let removed = false
    onTestFinished(() => removed ? undefined : superego(['machines', 'rm', 'Second']).then(() => {}, () => {}))
    const [hereRead, added] = await Promise.all([
      superegoJson(['read', here.id, '--wait']),
      superego(['machines', 'add', '--via', secondVia(), '--name', 'Second']),
    ])
    expect(hereRead).toMatchObject({ thread: { id: here.id, state: 'done' } })
    expect(added).toMatch(/Added Second \(/)
    const list = await superegoJson(['machines'])
    expect(list.map((m: any) => [m.label, m.state])).toEqual([['This computer', 'answers'], ['Second', 'answers']])

    const remote = await superegoJson(['start', '-m', 'second', '-p', 'over there'])
    expect(remote.machine).not.toBe('local')
    const [remoteRead, localThreads] = await Promise.all([
      superegoJson(['read', remote.id, '-m', 'Second', '--wait']),
      superegoJson(['threads']),
    ])
    expect(remoteRead).toMatchObject({ thread: { id: remote.id, state: 'done' } })
    expect(localThreads.some((s: any) => s.id === remote.id && s.title === 'over there')).toBe(false)
    // Unread: this computer's, and the other machine's through this computer's daemon.
    let unread: any
    await until(async () => { unread = await superegoJson(['unread']); return unread.threads.some((t: any) => t.id === remote.id) })
    expect(unread.threads).toContainEqual({ machine: expect.not.stringMatching(/^local$/), id: remote.id, title: 'over there', state: 'done' })
    expect(unread.threads.some((t: any) => t.machine === 'local')).toBe(true)
    expect(await superego(['unread', '--count'])).toBe(`${unread.count}\n`)
    expect(unread.count).toBe(unread.threads.length)

    await superego(['settings', 'set', 'agent.model', 'faux/faux-1', '--all'])
    const [remoteSettings, localSettings] = await Promise.all([
      superegoJson(['settings', '-m', 'Second']),
      superegoJson(['settings']),
    ])
    expect(remoteSettings.values['agent.model']).toBe('faux/faux-1')
    expect(localSettings.values['agent.model']).toBe('faux/faux-1')

    await superego(['machines', 'disable', 'Second'])
    expect((await superegoJson(['machines']))[1].state).toBe('disabled')
    await superego(['machines', 'rm', 'Second'])
    removed = true
    const [remaining] = await Promise.all([
      superegoJson(['machines']),
      expect(superego(['threads', '-m', 'Second'])).rejects.toThrow(/No machine called Second/),
    ])
    expect(remaining).toHaveLength(1)
  }, starting(2))

  it('works on a machine an extension made through this computer\'s daemon: asleep, woken, removed', async () => {
    const added = await superegoJson(['machines', 'add', '--via', secondVia(), '--name', 'Cloud'])
    const flag = join(home, 'stopped')
    const dir = join(home, 'user-extensions', 'vms')
    mkdirSync(dir, { recursive: true })
    // Its owner stops the daemon there, as a VM stopping would; the next link starts it.
    writeFileSync(join(dir, 'daemon.ts'), `
import { defineAction, defineDaemonExtension, RpcError } from 'superego'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const flag = ${JSON.stringify(flag)}, pid = ${JSON.stringify(join(home, 'second', 'daemon.pid'))}
export default defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
  superego.machines.own({
    look: async () => existsSync(flag) ? 'stopped' : 'running', start: async () => { rmSync(flag, { force: true }) },
    stop: async () => { writeFileSync(flag, ''); try { process.kill(Number(readFileSync(pid, 'utf8'))) } catch {} },
    archive: async () => { throw new Error('setup exited 1') }, print: async () => '', delete: async () => {},
    asked: async (machine, { name, params }) => { if (params?.no) throw new RpcError('off', 'Not now', { hint: 'Ask later.' }); return { machine, name, params } },
  }, { claim: [{ id: ${JSON.stringify(added.id)}, target: '', kind: { icon: 'cloud', noun: 'VM', detail: 'Acme' } }] })
  superego.action(defineAction({ id: 'vms.sleep', title: 'Sleep', runs: 'machine', expose: ['cli'], async run() { await superego.machines.sleep(${JSON.stringify(added.id)}); return null } }))
} })
`)
    await superego(['daemon', 'restart'])
    const cloud = async () => (await superegoJson(['machines'])).find((m: any) => m.id === added.id)
    let row: any
    await until(async () => { row = await cloud(); return row?.owned && row.state === 'answers' }).catch(async (error: Error) => { throw new Error(`${error.message}: ${JSON.stringify(row)} ${await superego(['extensions'])}`) })
    expect(await superego(['machines'])).toMatch(/Cloud +VM at Acme \(vms\) +answers \(/)
    // A process there asks this computer, over the link there is.
    const there = { SUPEREGO_HOME: join(home, 'second') }
    expect(JSON.parse(await superego(['ask-home', 'vms.key', '-'], '{"for":"seeds"}', undefined, there))).toEqual({ machine: added.id, name: 'vms.key', params: { for: 'seeds' } })
    await expect(superego(['ask-home', 'vms.key', '{"no":1}'], undefined, undefined, there)).rejects.toThrow(/^superego: Not now\nAsk later\.\n$/)
    await expect(superego(['ask-home', 'vms.key', '{no}'], undefined, undefined, there)).rejects.toThrow(/is JSON/)
    await expect(superego(['ask-home', 'vms.key'])).rejects.toThrow(/isn't connected: it may be asleep or offline/)
    await expect(superego(['ask-home', 'vms.key', '-m', 'Cloud'])).rejects.toThrow(/for this machine alone/)
    const thread = await superegoJson(['start', '-m', 'Cloud', '-p', 'over there'])
    await superegoJson(['read', thread.id, '-m', 'Cloud', '--wait'])
    // What its extensions publish and answer, over that link too.
    expect(await superegoJson(['get', 'processes.list', '--thread', thread.id, '-m', 'Cloud'])).toEqual([])
    expect(await superegoJson(['call', 'processes.list', '--thread', thread.id, '-m', 'Cloud'])).toEqual([])
    await expect(superego(['call', 'thread.list', '-m', 'Cloud'])).rejects.toThrow(/No extension on Cloud offers the command line a method thread\.list/)
    await superego(['do', 'vms.sleep'])
    await until(async () => (await superego(['machines'])).match(/Cloud .*asleep$/m) !== null)
    // Read from the copy here; nothing woke it.
    expect((await superegoJson(['threads', '-m', 'cloud'])).map((t: any) => t.id)).toContain(thread.id)
    expect(await superego(['read', thread.id, '-m', 'Cloud'])).toMatch(/over there/)
    expect(existsSync(flag)).toBe(true)
    await expect(superego(['machines', 'wake', 'Cloud'], undefined, undefined, { SUPEREGO_THREAD: '7' })).rejects.toThrow(/consent/)
    await expect(superego(['machines', 'disable', 'Cloud'])).rejects.toThrow(/sleeps when it isn't used/)
    await expect(superego(['machines', 'login', 'Cloud'])).rejects.toThrow(/only this computer's daemon reaches it/)
    expect(await superego(['machines', 'wake', 'Cloud'])).toMatch(/Cloud is up/)
    expect((await cloud()).state).toBe('answers')
    expect(await superego(['machines', 'rm', 'Cloud'])).toMatch(/Deleting Cloud: its branches and conversations are brought here first/)
  }, starting(3))

  it("adds this computer's project on another machine with project path add -m", async () => {
    const mine = join(home, 'acme'), theirs = join(home, 'acme-there')
    mkdirSync(mine)
    mkdirSync(theirs)
    const made = await superegoJson(['project', 'add', mine, '--name', 'Acme'])
    await superego(['machines', 'add', '--via', secondVia(), '--name', 'Second'])
    onTestFinished(() => superego(['machines', 'rm', 'Second']).then(() => {}, () => {}))
    expect(await superegoJson(['project', 'path', 'add', 'Acme', theirs, '-m', 'Second'])).toMatchObject({ id: made.id, name: 'Acme', paths: [theirs] })
  }, starting(1))

  it("allows and revokes a remote machine's profile and installed extension UI", async () => {
    const notes = notesDir()
    // Its profile's UI runs in this computer's window only once allowed here, for exactly what it is now.
    const ui = join(home, 'second', 'profiles', 'default', 'ui')
    mkdirSync(ui, { recursive: true })
    writeFileSync(join(home, 'second', 'profiles', 'default', 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./ui/badge.ts'] })\n`)
    writeFileSync(join(ui, 'badge.ts'), `import { label } from './label.ts'\nexport default { name: 'badge', setup() { console.log(label) } }\n`)
    writeFileSync(join(ui, 'label.ts'), `export const label: string = 'one'\n`)
    await superego(['machines', 'add', '--via', secondVia(), '--name', 'Second'])
    let removed = false
    onTestFinished(() => removed ? undefined : superego(['machines', 'rm', 'Second']).then(() => {}, () => {}))

    await expect(superego(['profile', 'allow-ui', 'default'])).rejects.toThrow(/-m <machine>/)
    const allowed = await superegoJson(['profile', 'allow-ui', 'default', '-m', 'Second'])
    expect(allowed).toMatchObject({ profile: { name: 'default', scope: 'user' }, files: [{ path: 'ui/badge.ts' }, { path: 'ui/label.ts' }] })
    const kept = async () => JSON.parse(await readFile(join(home, 'ui-allowed.json'), 'utf8'))
    expect(await kept()).toMatchObject([{ machine: allowed.machine, hash: allowed.hash }])
    writeFileSync(join(ui, 'label.ts'), `export const label: string = 'two'\n`)
    expect((await superegoJson(['profile', 'allow-ui', 'default', '-m', 'Second'])).hash).not.toBe(allowed.hash)
    expect(await kept()).toHaveLength(1)
    await superego(['profile', 'revoke-ui', 'default', '-m', 'Second'])
    expect(await kept()).toEqual([])
    await superego(['profile', 'allow-ui', 'default', '-m', 'Second'])
    // The installed extension's, by its name as by its folder.
    const ext = await superegoJson(['profile', 'allow-ui', 'notes', '-m', 'Second'])
    expect(ext).toMatchObject({ profile: { name: 'notes', dir: notes, extension: true }, files: [{ path: 'ui.tsx' }] })
    expect((await kept()).map((a: any) => a.profile.name)).toEqual(['default', 'notes'])
    await superego(['profile', 'revoke-ui', 'notes', '-m', 'Second'])
    expect((await kept()).map((a: any) => a.profile.name)).toEqual(['default'])
    expect((await superegoJson(['profile', 'allow-ui', notes, '-m', 'Second'])).hash).toBe(ext.hash)
    await expect(superego(['profile', 'allow-ui', 'nothing', '-m', 'Second'])).rejects.toThrow(/No profile or installed extension nothing on Second/)

    await superego(['machines', 'rm', 'Second'])
    removed = true
    expect(await kept()).toEqual([])
  }, starting(1))

  it('says which Superego each machine runs, and updates one through its own command', async () => {
    // A machine behind a stub: it connects as `connect --start` does, and for `connect --update` says what an install
    // would and restarts its daemon, as install-machine.sh ends.
    const third = join(home, 'third')
    const run = `env SUPEREGO_HOME='${third}' SUPEREGO_MODEL=faux '${process.execPath}' '${CLI}'`
    const stub = join(home, 'machine.sh')
    writeFileSync(stub, `case "$*" in\n  *--update*) echo "pulling"; ${run} daemon restart; echo "Installed";;\n  *) exec ${run} connect --start;;\nesac\n`)
    await superego(['machines', 'add', '--via', `sh '${stub}' connect --start`, '--name', 'Third'])
    onTestFinished(() => superego(['machines', 'rm', 'Third']).then(() => {}, () => {}))
    const all = await superegoJson(['machines'])
    const here = all.find((m: any) => m.id === 'local'), there = all.find((m: any) => m.label === 'Third')
    expect(here.version).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/), protocol: 2 })
    expect(there).toMatchObject({ drift: { state: 'current' } })
    expect(await superego(['machines'])).not.toContain('runs an')

    // One that says an older commit, and one that knows none (outside git).
    const older = fileURLToPath(new URL('./fixtures/older.mjs', import.meta.url))
    const behind = here.version.committedAt - 2 * 86_400_000
    await superego(['machines', 'add', '--via', `'${process.execPath}' '${older}' 5e9684c0ffee ${behind} sh '${stub}' connect --start`, '--name', 'Behind'])
    await superego(['machines', 'add', '--via', `'${process.execPath}' '${older}' none 0 sh '${stub}' connect --start`, '--name', 'Old'])
    const listed = await superego(['machines'])
    expect(listed).toMatch(/Behind .* runs an older Superego \(5e9684c, 2 days behind\)/)
    expect(listed).toMatch(/Old .* runs a Superego that doesn't know its commit/)
    await superego(['machines', 'rm', 'Behind'])
    await superego(['machines', 'rm', 'Old'])

    const before = (await superegoJson(['daemon', 'status'])).pid
    const updated = await superegoJson(['machines', 'update', 'Third'])
    expect(updated).toMatchObject({ updated: true, from: { commit: here.version.commit }, to: { commit: here.version.commit } })
    expect((await superegoJson(['daemon', 'status'])).pid).toBe(before)
    await expect(superego(['machines', 'update', 'local'])).rejects.toThrow(/updated by hand/)
    await superego(['machines', 'rm', 'Third'])
  }, starting(2))

  it('lists the machines that answer when one never does, leaving nothing of it running', async () => {
    // A machine whose command takes the connection and never answers: a shell, and a child of its own holding the pipes.
    // The daemon links to it too, as it does to every machine, and keeps its own copy running: only the copy the CLI
    // starts, given MUTE_PIDS, says where it runs. The daemon runs first, so it can't inherit that.
    await superego(['threads'])
    const mute = join(home, 'mute.sh')
    const pids = join(home, 'mute.pids')
    writeFileSync(mute, `[ -n "$MUTE_PIDS" ] && echo $$ > "$MUTE_PIDS"\nsleep 300 &\n[ -n "$MUTE_PIDS" ] && echo $! >> "$MUTE_PIDS"\nwait\n`)
    const file = join(home, 'machines.json')
    const before = existsSync(file) ? await readFile(file, 'utf8') : '[]'
    writeFileSync(file, JSON.stringify([...JSON.parse(before), { id: 'b1e55ed0-0000-4000-8000-000000000000', label: 'Mute', target: '', enabled: true, via: `sh '${mute}'` }]))
    onTestFinished(() => superego(['machines', 'rm', 'Mute']).then(() => {}, () => {}))
    // Given 4s each, not the default 15s, which it would wait through too.
    const started = Date.now()
    const listed = JSON.parse(await superego(['machines', '--json', '--timeout', '4'], undefined, undefined, { MUTE_PIDS: pids }))
    expect(Date.now() - started).toBeLessThan(14_000)
    expect(listed.find((m: any) => m.id === 'local')).toMatchObject({ state: 'answers' })
    expect(listed.find((m: any) => m.label === 'Mute')).toMatchObject({ state: 'not answering', kind: 'timeout' })
    const gone = (pid: number) => { try { process.kill(pid, 0); return false } catch { return true } }
    const [shell, child] = (await readFile(pids, 'utf8')).trim().split('\n').map(Number)
    expect(gone(shell!) && gone(child!)).toBe(true)
  }, starting(1))
})
