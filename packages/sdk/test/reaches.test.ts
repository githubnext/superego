// Two machines, as a lead's lanes on another machine use them: a test daemon reaching another (`reaches`), whose
// extension starts a thread there for one of its own (`parentAt`), reads what it's doing (`thread.activity`), and moves
// git between the two checkouts of a project (`machines.git`): this machine's unpushed main mirrored there by its
// daemon id, a worktree there started from it, and its branch fetched back. Both daemons run here, headless.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import threadReports from '../../../extensions/thread-reports/src/daemon.ts'
import worktrees from '../../../extensions/worktrees/src/daemon.ts'
import type { WorktreeStatus } from '../../../extensions/worktrees/src/shared.ts'
import { defineDaemonExtension, defineExtension, defineTool, obj, type DaemonApi } from '../src/index.ts'
import { callTool, say, testDaemon, type TestDaemon } from '../src/testing.ts'

let dir: string
const open: TestDaemon[] = []
beforeEach(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'superego-reaches-'))) })
afterEach(async () => {
  for (const daemon of open.splice(0).reverse()) await daemon.close()
  await rm(dir, { recursive: true, force: true })
})

/** The reaching machine's extension: its daemon half's API, to call the other machine as an extension does. */
function reacher() {
  let api!: DaemonApi
  const extension = defineDaemonExtension({ name: 'remote', setup(superego) { api = superego } })
  return { extension, api: () => api }
}

/** The machine reached ("box"), and the one reaching it ("mac"), with `remote`'s API there. */
async function machines(box: Parameters<typeof testDaemon>[0]) {
  const far = await testDaemon(box)
  open.push(far)
  const { extension, api } = reacher()
  const mac = await testDaemon({ extensions: [extension], reaches: [{ label: 'box', daemon: far }] })
  open.push(mac)
  // `fresh`: its API as set up now, after a restart of mac's.
  return { box: far, mac, api: api(), fresh: api, link: mac.reached('box') }
}

it("starts a thread there for one here (parentAt): kept apart from parent, quiet there until the user writes to it, its activity read from here", async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const slow = defineDaemonExtension({
    name: 'slow',
    setup(superego) {
      superego.agent(defineExtension({ name: 'slow', tools: [
        defineTool({ name: 'build', description: 'Build.', parameters: obj({}, { open: true }), async execute() { await held; return { output: [{ type: 'text', text: 'built' }] } } }),
      ] }))
    },
  })
  const { box, mac, api, link } = await machines({ extensions: [threadReports, slow], model: [callTool('build', { command: 'pnpm build' }), say('zz-built'), say('zz-more'), say('zz-mine')] })
  const lead = await mac.thread(undefined, { title: 'Lead' })
  const parentAt = { machine: api.machine.id, thread: lead.id }
  const call = <T,>(method: string, params: unknown) => api.machines.call(link, method, params) as Promise<T>

  const lane = await call<ThreadInfo>('thread.start', { prompt: 'Build it', title: 'Lane', parentAt })
  expect(lane.parentAt).toEqual(parentAt)
  expect(lane.parent).toBeUndefined()
  // What it's doing, read from here while it does it; nothing once it's done.
  let doing: { activity: unknown } = { activity: null }
  await box.waitFor(lane.id, async () => (doing = await call<{ activity: unknown }>('thread.activity', { thread: lane.id })).activity !== null, 'its activity')
  expect(doing.activity).toEqual({ tool: 'build', subject: 'pnpm build', command: 'pnpm build', since: expect.any(Number) })
  // Working for its parent from the start: quiet there, which no parent of its own hears.
  expect((await box.info(lane.id)).quiet).toBe(true)
  release()
  await box.idle(lane.id)
  expect(await call('thread.activity', { thread: lane.id })).toEqual({ activity: null })
  const read = await call<{ thread: ThreadInfo; answer: string }>('thread.read', { thread: lane.id })
  expect(read).toMatchObject({ thread: { parentAt, status: { state: 'done' } }, answer: 'zz-built' })
  expect(read.thread.quiet).toBe(true)
  // Its first message is the extension's that started it, not the user's; its agent is told its answer is relayed.
  expect(await box.transcript(lane.id)).toContain('"by":"remote"')
  const { value } = await box.call<{ value: unknown }>('thread.watch', { thread: lane.id })
  expect(JSON.stringify(value)).toContain('You were started by a thread on another machine')
  // The extension's message from afar keeps it working for its parent; the user's own hands it to them.
  await call('thread.send', { thread: lane.id, text: 'And the docs?' })
  await box.waitFor(lane.id, async () => (await box.transcript(lane.id)).includes('zz-more'), 'its answer')
  await box.idle(lane.id)
  expect((await box.info(lane.id)).quiet).toBe(true)
  await box.send(lane.id, 'Mine now')
  expect((await box.info(lane.id)).quiet).toBeUndefined()
  // Listed with it there, and nothing here: the lead has no child of its own.
  expect((await call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === lane.id)?.parentAt).toEqual(parentAt)
  expect((await mac.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead.id)).toEqual([])

  // Not both kinds of parent, and not one naming the machine it's started on.
  await expect(call('thread.start', { parentAt, parent: lane.id })).rejects.toThrow(/not both/)
  const boxId = api.machines.list().find((m) => m.id === link)!.machine!.id
  await expect(call('thread.start', { parentAt: { machine: boxId, thread: lane.id } })).rejects.toThrow(/names this machine/)
}, 60_000)

it("mirrors this machine's unpushed main into the other's checkout by its daemon id, starts a worktree there from it, and fetches its branch back", async () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim()
  const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), `${file}\n`); git(cwd, 'add', file); git(cwd, 'commit', '-q', '-m', file); return git(cwd, 'rev-parse', 'HEAD') }
  // The project, committed with its id; the box's checkout a clone, as from a shared origin; then work here, unpushed.
  const here = join(dir, 'mac-checkout')
  mkdirSync(join(here, '.superego'), { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', here])
  writeFileSync(join(here, '.superego', 'project.json'), JSON.stringify({ id: 'lanes-test' }))
  git(here, 'add', '.'); git(here, 'commit', '-q', '-m', 'start')
  const there = join(dir, 'box-checkout')
  execFileSync('git', ['clone', '-q', here, there])
  const unpushed = commit(here, 'unpushed.md')
  const boxHead = git(there, 'rev-parse', 'HEAD')
  const origin = git(there, 'rev-parse', 'refs/remotes/origin/main')

  const { box, mac, api, fresh, link } = await machines({ extensions: [worktrees] })
  // Its checkout there isn't the project's yet: refused, saying how to add it.
  await mac.dispatch('project.create', { path: here })
  await expect(api.machines.git.mirror(link, { project: 'lanes-test' })).rejects.toMatchObject({ kind: 'not_found', message: 'box has no folder of project mac-checkout' })
  await box.dispatch('project.create', { path: there })

  // Named "origin": a name, not where the mirror goes, so box's own origin/main is never touched.
  await mac.dispatch('settings.set', { key: 'machine.name', value: 'origin' })
  const mirrored = await api.machines.git.mirror(link, { project: 'lanes-test' })
  const ref = `refs/superego/mirrors/${api.machine.id}/main`
  expect(mirrored).toEqual({ path: there, branch: 'main', commit: unpushed, ref })
  expect(git(there, 'rev-parse', ref)).toBe(unpushed)
  expect(git(there, 'rev-parse', 'refs/remotes/origin/main')).toBe(origin)
  // Nothing there checked out moved.
  expect(git(there, 'rev-parse', 'HEAD')).toBe(boxHead)
  expect(git(there, 'status', '--porcelain')).toBe('')
  // A branch there of the same short name doesn't stand in for it: the lane starts from the full ref.
  git(there, 'branch', `superego/mirrors/${api.machine.id}/main`, boxHead)

  // A lane there, in a worktree from the mirror.
  const lane = await api.machines.call(link, 'thread.start', {
    cwd: there, title: 'Lane', parentAt: { machine: api.machine.id, thread: '1' }, options: { worktrees: { base: ref } },
  }) as ThreadInfo
  const tree = lane.facts!.worktrees as { path: string; branch: string; base: string }
  expect(tree.base).toBe(unpushed)
  expect(existsSync(join(tree.path, 'unpushed.md'))).toBe(true)
  const done = commit(tree.path, 'lane.md')
  expect(await api.machines.call(link, 'worktrees.status', { thread: lane.id })).toMatchObject({ tip: done, ahead: 1, merged: false } satisfies Partial<WorktreeStatus>)

  // Renamed while the lane works from it: mirrored again, the same ref, so the lane's base is still there.
  await mac.dispatch('settings.set', { key: 'machine.name', value: "Mikkel's Mac" })
  expect(await api.machines.git.mirror(link, { project: 'lanes-test' })).toEqual(mirrored)
  const mirrors = () => git(there, 'for-each-ref', '--format=%(refname)', 'refs/superego', 'refs/remotes').split('\n').filter((r) => !r.startsWith('refs/remotes/origin/'))
  expect(mirrors()).toEqual([ref])
  expect(await api.machines.call(link, 'worktrees.status', { thread: lane.id })).toMatchObject({ tip: done, ahead: 1, merged: false })

  // Its branch, fetched back here to land, into a ref of this fetch's own: one a daemon left mid-land is swept first.
  const boxId = api.machines.list().find((m) => m.id === link)!.machine!.id
  git(here, 'update-ref', `refs/superego/lanes/${boxId}/left-behind`, unpushed)
  const fetched = await api.machines.git.fetch(link, { project: 'lanes-test', branch: tree.branch })
  expect(fetched).toEqual({ path: there, ref: expect.stringMatching(new RegExp(`^refs/superego/lanes/${boxId}/${tree.branch}@[0-9a-f]{8}$`)), commit: done })
  expect(git(here, 'rev-parse', fetched.ref)).toBe(done)
  const again = await api.machines.git.fetch(link, { project: 'lanes-test', branch: tree.branch })
  expect(again.ref).not.toBe(fetched.ref)
  expect(git(here, 'for-each-ref', '--format=%(refname)', 'refs/superego/lanes').split('\n').sort()).toEqual([fetched.ref, again.ref].sort())
  // Landed here (a fast-forward) and mirrored again, under its new name: the lane's work is merged there.
  git(here, 'merge', '-q', '--ff-only', fetched.ref)
  expect((await api.machines.git.mirror(link, { project: 'lanes-test' })).commit).toBe(done)
  expect(await api.machines.call(link, 'worktrees.status', { thread: lane.id })).toMatchObject({ tip: done, ahead: 0, merged: true })

  // Only a branch's name, and only folders the project has.
  await expect(api.machines.git.fetch(link, { project: 'lanes-test', branch: '--upload-pack=touch' })).rejects.toMatchObject({ kind: 'invalid' })
  await expect(api.machines.git.mirror(link, { project: 'lanes-test', there: dir })).rejects.toMatchObject({ kind: 'invalid' })

  // Across a restart, renamed again: still the one ref.
  await mac.dispatch('settings.set', { key: 'machine.name', value: 'studio' })
  await mac.restart()
  await mac.until(async () => fresh().machines.list().find((m) => m.id === link)?.state === 'connected', 'box linked again')
  expect(await fresh().machines.git.mirror(link, { project: 'lanes-test' })).toMatchObject({ ref })
  expect(mirrors()).toEqual([ref])
  // Unnamed: its hostname's first label.
  await mac.dispatch('settings.set', { key: 'machine.name', value: '' })
  expect(fresh().machine.name).toBe(hostname().split('.')[0])
}, 60_000)

it("follows the other machine's threads as they change: none while it's away, again once it's back, until stopped", async () => {
  const { box, mac, api, link } = await machines({})
  const seen: (string[] | null)[] = []
  const titles = () => seen.at(-1)
  const until = (check: (last: string[] | null | undefined) => boolean, what: string) => mac.until(async () => check(titles()), what)
  const stop = api.machines.watchThreads(link, (threads) => seen.push(threads && threads.map((t) => t.title).sort()))
  await until((last) => Array.isArray(last), 'its threads')
  expect(titles()).toEqual([])
  // A change there is heard here at once.
  await box.thread(undefined, { title: 'Lane' })
  await until((last) => Boolean(last?.includes('Lane')), 'the new thread')

  // Away: null, once; back: its threads again, as they are then.
  await box.restart({
    whileStopped: async () => {
      await until((last) => last === null, 'away')
      expect(seen.filter((s) => s === null)).toHaveLength(1)
    },
  })
  await until((last) => Boolean(last?.includes('Lane')), 'back')
  await box.thread(undefined, { title: 'After' })
  await until((last) => Boolean(last?.includes('After')), 'a change after it came back')

  // Stopped: nothing more.
  stop()
  const told = seen.length
  await box.thread(undefined, { title: 'Unheard' })
  await new Promise((r) => setTimeout(r, 200))
  expect(seen).toHaveLength(told)
}, 30_000)
