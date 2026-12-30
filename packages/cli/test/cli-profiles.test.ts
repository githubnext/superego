// `superego profile` and `superego extension`, end to end (harness.ts): a project's profile and the user's, the one new
// threads start with, sources of profiles, and what only the user may allow.
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { connectSocket } from '@superegotools/daemon/client'
import { PROFILE_APPROVAL_ANSWER, PROFILE_APPROVALS, PROTOCOL_VERSION, type ExtensionsReport, type ProfileApproval } from '@superegotools/protocol'
import { home, starting, superego, superegoJson, until, useHome } from './harness.ts'

describe('superego', () => {
  useHome({ authorTypes: true })

  it("makes a project's profile, loads its extensions in the real daemon, and asks again after an edit", async () => {
    mkdirSync(join(home, 'acme'), { recursive: true })
    const project = realpathSync(join(home, 'acme'))
    const made = await superegoJson(['profile', 'new', 'support'], undefined, project)
    expect(made.dir).toBe(join(project, '.superego', 'profiles', 'support'))
    expect(lstatSync(join(made.dir, 'node_modules')).isSymbolicLink()).toBe(true)
    // Superego's own (the repository's profiles/) listed after: not this test's.
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'support', scope: 'project', allowed: true }])
    // A prompt and a tool, imported from 'superego' as a profile does: Node's loader in the daemon answers it.
    writeFileSync(join(made.dir, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Answer customers.', extensions: ['./orders.ts'] })\n`)
    writeFileSync(join(made.dir, 'orders.ts'), `import { defineExtension, defineTool, obj, str } from 'superego'
export default defineExtension({ name: 'orders', tools: [defineTool({ name: 'find_order', label: 'Find order', description: 'Find an order.', parameters: obj({ number: str() }), async execute() { return { output: [{ type: 'text', text: 'shipped' }] } } })] })
`)
    await expect(superego(['start', project, '-P', 'support'])).rejects.toThrow(/allow/)
    await superego(['profile', 'allow', 'support'], undefined, project)
    const thread = await superegoJson(['start', project, '-P', 'support', '-p', 'hello'])
    expect(thread.profile).toMatchObject({ name: 'support', scope: 'project' })
    expect(await superegoJson(['read', thread.id, '--wait'])).toMatchObject({ thread: { id: thread.id, state: 'done' } })
    // Its types again, as after a fresh clone: still allowed, since only its tsconfig.json was written.
    rmSync(join(made.dir, 'node_modules'))
    rmSync(join(made.dir, 'tsconfig.json'))
    expect(await superegoJson(['profile', 'types'], undefined, project)).toMatchObject([{ name: 'support', written: [join(made.dir, 'node_modules'), join(made.dir, 'tsconfig.json')] }])
    expect(existsSync(join(made.dir, 'tsconfig.json'))).toBe(true)
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'support', allowed: true }])
  }, starting(1))

  it("reads the live values and methods extensions offer it, and nothing else, with get and call", async () => {
    mkdirSync(join(home, 'builds'), { recursive: true })
    const project = realpathSync(join(home, 'builds'))
    const { dir } = await superegoJson(['profile', 'new', 'builds'], undefined, project)
    writeFileSync(join(dir, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./builds.ts'] })\n`)
    writeFileSync(join(dir, 'builds.ts'), `import { defineAction, int, obj, opt, str, RpcError, type DaemonExtension } from 'superego'
export default {
  name: 'builds',
  setup(superego) {
    superego.value('builds.count', 3, { expose: ['cli'] })
    superego.value('builds.private', 'mine')
    superego.value('builds.word', 'green', { expose: ['cli'] })
    const queue = superego.scopedValue<string[]>('builds.queue', [], { expose: ['cli'] })
    queue.set('a', ['lint'])
    queue.set(${JSON.stringify(project)}, ['ship'])
    const notes = superego.state<{ note: string }>({ publish: { key: 'builds.notes', empty: { note: 'none' }, expose: ['cli'] } })
    superego.method('builds.status', ({ thread, last }) => ({ thread, last: last ?? 1 }), { params: obj({ thread: str(), last: opt(int()) }), expose: ['cli'] })
    superego.method('builds.secret', () => 'mine')
    superego.method('builds.nothing', () => null, { expose: ['cli'] })
    superego.method('builds.broken', () => { throw new RpcError('failed', 'The build server is down') }, { expose: ['cli'] })
    superego.action(defineAction({ id: 'builds.note', title: 'Note', expose: ['ui', 'cli'], params: obj({ thread: str(), note: str() }), async run({ thread, note }) { await notes.set(thread, { note }); return null } }))
    superego.action(defineAction({ id: 'builds.trust', title: 'Trust', consent: true, run: () => null }))
  },
} satisfies DaemonExtension
`)
    await superego(['profile', 'allow', 'builds'], undefined, project)
    const { id } = await superegoJson(['start', project, '-P', 'builds', '-p', 'hello'])
    await superego(['read', id, '--wait'])

    expect(await superego(['get', 'builds.count'])).toBe('3\n')
    expect(await superego(['get', 'builds.word'])).toBe('green\n')
    expect(await superego(['get', 'builds.word', '--json'])).toBe('"green"\n')
    expect(await superegoJson(['get', 'builds.queue', '--thread', 'a'])).toEqual(['lint'])
    expect(await superegoJson(['get', 'builds.queue', '--scope', 'unset'])).toEqual([])
    expect(await superegoJson(['get', 'builds.queue', '--folder', '.'], undefined, project)).toEqual(['ship'])
    expect(await superegoJson(['get', 'builds.queue'])).toEqual({ a: ['lint'], [project]: ['ship'] })
    // Kept with the thread: read in as it's asked for, not the null it is until then.
    expect(await superegoJson(['get', 'builds.notes', '--thread', id])).toEqual({ note: 'none' })
    await superego(['do', 'builds.note', '--thread', id, '--note', 'flaky'])
    expect(await superegoJson(['get', 'builds.notes', '--thread', id])).toEqual({ note: 'flaky' })
    await expect(superego(['get', 'builds.notes'])).rejects.toThrow(/say which with --thread/)
    await expect(superego(['get', 'builds.count', '--thread', id])).rejects.toThrow(/leave the scope out/)
    await expect(superego(['get', 'builds.queue', '--thread', 'a', '--scope', 'b'])).rejects.toThrow(/One of --thread/)

    // Params as `do` takes them, coerced to the method's schema and checked by it.
    expect(await superegoJson(['call', 'builds.status', '--thread', id, '--last', '2'])).toEqual({ thread: id, last: 2 })
    expect(await superegoJson(['call', 'builds.status', '--params', JSON.stringify({ thread: id })])).toEqual({ thread: id, last: 1 })
    expect(await superego(['--json', 'call', 'builds.nothing'])).toBe('null\n')
    await expect(superego(['call', 'builds.status'])).rejects.toThrow(/thread/)
    await expect(superego(['call', 'builds.broken'])).rejects.toThrow(/The build server is down/)
    expect(await superego(['call', '--help'])).toMatch(/^Usage:\n {2}superego call <method>/)

    // Not one its author didn't offer, a bundled extension's that spends or changes something, nor the core's own.
    const agent = (args: string[]) => superego(args, undefined, project, { SUPEREGO_THREAD: id })
    for (const key of ['builds.private', 'claude-agent.alwaysAllowedRevision', 'mcp-servers.servers', 'auth.rejected', 'view.list']) {
      await expect(superego(['get', key]), key).rejects.toThrow(`No extension on This computer offers the command line a live value ${key}`)
    }
    for (const method of ['builds.secret', 'suggestions.opening', 'git.intents', 'github.intents', 'terminal.resize', 'thread-reports.claim', 'thread-reports.idle', 'thread.list', 'action.run', 'relay.call']) {
      await expect(superego(['call', method]), method).rejects.toThrow(`No extension on This computer offers the command line a method ${method}`)
    }
    // Nor an action, whoever may run it: `do` does, by its exposure and consent.
    await expect(superego(['call', 'builds.note', '--thread', id, '--note', 'x'])).rejects.toThrow(/is an action, not a method\nRun it: superego do builds\.note/)
    for (const as of [superego, agent]) for (const action of ['builds.trust', 'secrets.set', 'claude-agent.alwaysAllowed', 'claude-agent.revokeAlwaysAllowed']) {
      await expect(as(['call', action]), action).rejects.toThrow(`${action} is an action, not a method`)
    }
    for (const action of ['builds.trust', 'claude-agent.alwaysAllowed']) await expect(agent(['do', action]), action).rejects.toThrow(`${action} can't be run from cli`)
    expect(await superego(['extensions'])).toMatch(/read with superego get: builds\.count; builds\.word; builds\.queue; builds\.notes\n {2}read with superego call: builds\.status; builds\.nothing; builds\.broken\n/)
    // What Superego's own extensions offer, each reviewed: reads that change nothing, call no model and show nothing kept for the user alone.
    const { extensions } = await superegoJson<ExtensionsReport>(['extensions'])
    const own = extensions.filter((e) => e.name !== 'builds').flatMap((e) => e.reads ?? [])
    expect(own.flatMap((r) => r.methods).sort()).toEqual(['git.bases', 'git.diff', 'processes.list', 'skills.list', 'worktrees.status'])
    expect(own.flatMap((r) => r.values.map((v) => v.name)).sort()).toEqual(['github.status', 'processes.list'])
    // What only reads, an agent's shell may too.
    expect(await agent(['get', 'builds.count'])).toBe('3\n')
    expect(await superegoJson(['get', 'builds.notes', '--thread', id])).toEqual({ note: 'flaky' })
  }, starting(1) + 60_000)

  it("says and picks the profile new threads start with: this project's, or yours", async () => {
    mkdirSync(join(home, 'shop'), { recursive: true })
    const project = realpathSync(join(home, 'shop'))
    await superego(['profile', 'new', 'support'], undefined, project)
    await superego(['profile', 'new', 'lead', '--user'])
    onTestFinished(async () => {
      await superego(['settings', 'reset', 'profile.default']).catch(() => {})
      rmSync(join(home, 'profiles', 'lead'), { recursive: true, force: true })
    })
    expect(await superego(['profile', 'default'], undefined, project)).toMatch(/^New threads here start with (no profile|default \(your default\))\n$/)
    expect(await superego(['profile', 'default', 'lead', '--user'], undefined, project)).toBe('New threads here start with lead (your default)\n')
    // A project's pick is its setting: a folder in none has to be made one first.
    await expect(superego(['profile', 'default', 'support'], undefined, project)).rejects.toThrow(/isn't in a project/)
    const made = await superegoJson(['project', 'add'], undefined, project)
    onTestFinished(async () => { await superego(['project', 'rm', made.id]).catch(() => {}) })
    expect(await superego(['profile', 'default', 'support'], undefined, project)).toBe(
      "New threads here start with support (this project's default)\nWithout this project's pick: lead (your default). Unpick it: superego profile default --reset\n")
    expect((await superegoJson(['start', project])).profile).toMatchObject({ name: 'support', scope: 'project' })
    expect(await superegoJson(['profile', 'default', '--none'], undefined, project)).toMatchObject({ from: 'project', picked: null })
    expect(await superego(['profile', 'default', '--reset'], undefined, project)).toBe('New threads here start with lead (your default)\n')
    await expect(superego(['profile', 'default', 'nope'], undefined, project)).rejects.toThrow(/No profile nope/)
  })

  it('installs a folder of profiles as a source: yours, found by name and by folder, until removed', async () => {
    const sources = realpathSync(home)
    const folder = join(sources, 'my-profiles')
    mkdirSync(join(folder, 'profiles', 'writer'), { recursive: true })
    writeFileSync(join(folder, 'profiles', 'writer', 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Write.' })\n`)
    // An agent can't trust code for the user.
    await expect(superego(['profile', 'install', folder], undefined, undefined, { SUPEREGO_THREAD: 'agent-thread' })).rejects.toThrow(/the user's consent/)
    // A folder as a path from here: the daemon is told where it is.
    expect(await superego(['profile', 'install', 'my-profiles'], undefined, sources)).toBe(`Installed ${folder} (${folder}): writer\n`)
    onTestFinished(async () => { await superego(['profile', 'remove', folder]).catch(() => {}) })
    expect(await superego(['profile', 'install', folder])).toMatch(/^Had /)
    expect(await superegoJson(['profile', 'sources'])).toMatchObject([{ source: folder, kind: 'local', state: 'ready', profiles: [{ name: 'writer' }] }])
    expect(await superego(['profile'], undefined, sources)).toMatch(new RegExp(`writer\\s+yours, from ${folder}`))
    expect(await superegoJson(['profile', 'update'])).toEqual([{ source: folder, result: 'local' }])

    // Yours, by name or by folder, like those in ~/.superego/profiles.
    const made = await superegoJson(['extension', 'new', 'notes', '--user', '-P', 'writer'])
    expect(made.dir).toBe(join(folder, 'profiles', 'writer'))
    expect(await superego(['extension', 'reload'], undefined, join(folder, 'profiles', 'writer'))).toMatch(/Profile writer \(yours, from .*: the one you're in/)
    expect(await superegoJson(['profile', 'types', 'writer', '--user'])).toMatchObject([{ name: 'writer', dir: join(folder, 'profiles', 'writer') }])
    // A checkout of the source's that no source lists (a worktree): its tests run on its own files, there.
    const checkout = join(sources, 'checkout', 'profiles', 'writer')
    cpSync(join(folder, 'profiles', 'writer'), checkout, { recursive: true })
    const tested = await superego(['extension', 'test', 'notes.test.ts'], undefined, join(checkout, 'notes'))
    expect(tested).toMatch(new RegExp(`^Profile writer \\(yours, ${checkout}\\): the one you're in`))
    expect(tested).toContain('passed')

    expect(await superego(['profile', 'remove', 'my-profiles'], undefined, sources)).toBe(`Removed ${folder}\n`)
    expect(await superegoJson(['profile', 'sources'])).toEqual([])
    expect(existsSync(join(folder, 'profiles', 'writer', 'profile.ts'))).toBe(true)
    await expect(superego(['profile', 'remove', folder])).rejects.toThrow(/No profile source/)
  }, starting(1))

  it("checks a profile's types with no tsconfig.json of its own (one written by hand), writing none in it", async () => {
    const dir = join(home, 'profiles', 'handmade')
    mkdirSync(dir, { recursive: true })
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./notes.ts'] })\n`)
    writeFileSync(join(dir, 'notes.ts'), `import { defineExtension } from 'superego'\nexport default defineExtension({ name: 'notes' })\n`)
    const test = (body: string) => writeFileSync(join(dir, 'notes.test.ts'), `import { expect, it } from 'vitest'
import notes from './notes.ts'
const results: { text: string }[] = [{ text: 'a' }]
it('is named', () => { expect(notes.name).toBe('notes') })
${body}
`)
    const run = () => superego(['extension', 'test', '-P', 'handmade', '--user'])
    // Its tests pass: only the types fail it, under the author's strict options (noUncheckedIndexedAccess among them).
    test(`export const n: number = 'str'\nexport const first: string = results[0].text\n`)
    const failed = await run().then(() => undefined, (error: Error & { stdout: string }) => error.stdout)
    expect(failed).toMatch(/notes\.test\.ts\(5,14\): error TS2322/)
    expect(failed).toMatch(/notes\.test\.ts\(6,30\): error TS2532/)
    expect(failed).toContain('2 type errors: no tests run')
    test(`export const first: string | undefined = results[0]?.text\n`)
    expect(await run()).toMatch(/1 passed/)
    test(`export enum State { Queued }\n`)
    expect(await run().then(() => undefined, (error: Error & { stdout: string }) => error.stdout)).toMatch(/notes\.test\.ts\(5,13\): error TS1294/)
    expect(existsSync(join(dir, 'tsconfig.json'))).toBe(false)
    expect(existsSync(join(dir, 'node_modules'))).toBe(false)
  })

  it('asks the user in its thread when an agent allows a profile, and waits for their answer', async () => {
    mkdirSync(join(home, 'agent-asks'), { recursive: true })
    const project = realpathSync(join(home, 'agent-asks'))
    const thread = (await superegoJson<{ id: string }>(['do', 'thread.start', '--params', JSON.stringify({ cwd: project, noProfile: true })])).id
    const agent = (args: string[]) => superego(args, undefined, project, { SUPEREGO_THREAD: thread })
    await agent(['profile', 'new', 'asked'])
    const { peer, socket } = await connectSocket(join(home, 'superego.sock'))
    onTestFinished(() => { socket.destroy() })
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    const card = async () => (await peer.call<{ value: ProfileApproval[] | null }>('value.watch', { key: PROFILE_APPROVALS, scope: thread })).value?.[0]
    for (const allow of [false, true]) {
      const asked = agent(['profile', 'allow', 'asked']).then((out) => ({ out }), (error: Error) => ({ error: error.message }))
      await until(async () => Boolean(await card()))
      await peer.call(PROFILE_APPROVAL_ANSWER, { id: (await card())!.id, allow })
      expect(await asked).toEqual(allow ? { out: expect.stringContaining(`Allowed asked (${join(project, '.superego/profiles/asked')})`) } : { error: expect.stringMatching(/didn't allow the profile asked/) })
    }
  }, starting(1))

  it("never gives the user's consent for an agent: run from a thread's shell, it's refused", async () => {
    mkdirSync(join(home, 'agent-made'), { recursive: true })
    const project = realpathSync(join(home, 'agent-made'))
    const agent = (args: string[]) => superego(args, undefined, project, { SUPEREGO_THREAD: 'agent-thread' })
    // Made, but not allowed: that waits for the user.
    expect(await agent(['profile', 'new', 'helper'])).toMatch(/runs only once the user allows it/)
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'helper', allowed: false }])
    // Asked for by a thread there isn't: refused, nothing allowed.
    await expect(agent(['profile', 'allow', 'helper'])).rejects.toThrow()
    await expect(agent(['profile', 'allow', 'helper', '-m', 'elsewhere'])).rejects.toThrow()
    await expect(agent(['do', 'profile.allow', '--cwd', project, '--name', 'helper'])).rejects.toThrow(/the user's consent/)
    await expect(agent(['profile', 'allow-ui', 'helper'])).rejects.toThrow(/the user's consent/)
    await expect(agent(['do', 'web.pair'])).rejects.toThrow(/the user's consent/)
    await expect(agent(['do', 'settings.set', '--key', 'outside.startThreads', '--value', 'true'])).rejects.toThrow(/Can start threads: that's the user's consent/)
    // A machine reached by running a command runs it here.
    await expect(agent(['machines', 'add', '--via', 'nc box 22'])).rejects.toThrow(/Reach a machine through a command: that's the user's consent/)
    await expect(agent(['machines', 'add', 'me@box', '--command', 'sh -c x'])).rejects.toThrow(/the user's consent/)
    // The window's alone, from any command line.
    await expect(agent(['do', 'mcp-servers.allow', '--name', 'any'])).rejects.toThrow(/mcp-servers\.allow can't be run from cli/)
    await expect(superego(['do', 'mcp-servers.allow', '--name', 'any'])).rejects.toThrow(/mcp-servers\.allow can't be run from cli/)
    // What isn't consent, it does.
    await agent(['do', 'settings.set', '--params', JSON.stringify({ key: 'web.port', value: 7778 })])
    expect((await superegoJson(['actions', 'log'])).findLast((e: any) => e.id === 'profile.allow')).toMatchObject({ ok: false, client: { from: 'agent-thread' } })
    // The user, in their own terminal.
    await superego(['profile', 'allow', 'helper'], undefined, project)
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'helper', allowed: true }])
  }, starting(1))
})
