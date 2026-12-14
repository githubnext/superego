// worktrees against a real daemon: a thread's own worktree made, removed when archived clean, kept with changes, put
// back when unarchived; its branch deleted when merged and made again, kept when not; and what a previous process left
// half done (folders half-deleted, merged branches kept) swept.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectSocket, defineDaemonExtension, type DaemonExtension } from '@superegotools/daemon'
import { PROTOCOL_VERSION, RpcError, type Json, type ThreadInfo } from '@superegotools/protocol'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import worktrees from '../src/daemon.ts'
import { MERGED, STATUS, type Worktree, type WorktreeStatus } from '../src/shared.ts'

// The test's folder: the daemon's data, and (most tests) the repository too.
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-worktrees-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const open = (more: DaemonExtension[] = [], options: Parameters<typeof testDaemon>[0] = {}) => testDaemon({ extensions: [worktrees, ...more], dataDir: dir, ...options })
const listed = async (daemon: TestDaemon, archived = false) => daemon.call<ThreadInfo[]>('thread.list', { archived })
const find = async (daemon: TestDaemon, id: string) => [...await listed(daemon), ...await listed(daemon, true)].find((t) => t.id === id)
const start = (daemon: TestDaemon, params: Record<string, unknown>) => daemon.call<ThreadInfo>('thread.start', params)
/** A thread's worktree, as clients see it: the extension's fact. */
const treeOf = (thread: ThreadInfo | undefined) => thread?.facts?.worktrees as Worktree | undefined
/** Archive a thread: what `thread.archive` says (`notes`). */
const archive = (daemon: TestDaemon, id: string) => daemon.call<{ notes: Record<string, string> }>('thread.archive', { thread: id })
/** A repository in the test's folder, with a first commit; what the daemon keeps there ignored. */
function repository() {
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-q', dir])
  writeFileSync(join(dir, 'readme.md'), 'hi\n')
  git('add', '.'); git('commit', '-q', '-m', 'start')
  return git
}

it('is required, and announced', async () => {
  const daemon = await open()
  expect(daemon.extensions.map((e) => e.name)).toContain('worktrees')
  await daemon.close()
})

it('gives a thread in a repository a worktree of its own when asked, in the same project, removed when archived clean', async () => {
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-q', dir])
  await mkdir(join(dir, 'app'))
  await writeFile(join(dir, 'app/readme.md'), 'hi\n')
  git('add', '.'); git('commit', '-q', '-m', 'start')
  const root = await realpath(dir)
  const daemon = await open()
  // Started in a folder below the top: the same folder, in its own worktree.
  const thread = await start(daemon, { cwd: join(dir, 'app'), title: 'Fix the login flow', options: { worktrees: true } })
  const tree = treeOf(thread)!
  expect(tree.branch).toMatch(new RegExp(`^${daemon.app.id}/fix-the-login-flow-[0-9a-f]{6}$`))
  expect(thread.cwd).toBe(join(tree.path, 'app'))
  expect(thread.project).toEqual({ root, name: basename(root) })
  expect(git('branch', '--list', tree.branch)).toContain(tree.branch)
  // Otherwise in place: the same project.
  const here = await start(daemon, { cwd: dir })
  expect(treeOf(here)).toBeUndefined()
  expect(here.project.root).toBe(root)
  // Archived with nothing uncommitted: the worktree goes, and its branch, merged (nothing on it); unarchived, both are back.
  expect(await archive(daemon, thread.id)).toEqual({ notes: { worktrees: `Removed the worktree ${tree.path}; branch ${tree.branch} deleted (merged).` } })
  expect(existsSync(tree.path)).toBe(false)
  expect(git('branch', '--list', tree.branch)).toBe('')
  // Let go of by git at once; its files deleted after.
  expect(git('worktree', 'list')).not.toContain(tree.path)
  await daemon.until(async () => (await readdir(dirname(tree.path))).length === 0, 'its files deleted')
  await daemon.call('thread.unarchive', { thread: thread.id })
  expect(existsSync(join(tree.path, 'app/readme.md'))).toBe(true)
  // With changes in it, archiving leaves it be.
  await writeFile(join(tree.path, 'app/wip.md'), 'wip\n')
  expect(await archive(daemon, thread.id)).toEqual({ notes: { worktrees: `Kept the worktree ${tree.path}: it has uncommitted changes.` } })
  expect(existsSync(join(tree.path, 'app/wip.md'))).toBe(true)
  // Gone already (deleted by hand): said so, not that it was removed.
  await daemon.call('thread.unarchive', { thread: thread.id })
  await rm(tree.path, { recursive: true, force: true })
  expect((await archive(daemon, thread.id)).notes).toEqual({ worktrees: `Its worktree ${tree.path} was already gone; branch ${tree.branch} deleted (merged).` })
  await daemon.close()
})

it("keeps a project's worktrees under its id: two repositories of one folder name apart", async () => {
  const repo = (path: string) => {
    mkdirSync(path, { recursive: true })
    const git = (...args: string[]) => execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '-q', path])
    writeFileSync(join(path, 'readme.md'), 'hi\n')
    git('add', '.'); git('commit', '-q', '-m', 'start')
    return path
  }
  const shop = repo(join(dir, 'acme', 'app'))
  const blog = repo(join(dir, 'other', 'app'))
  const loose = repo(join(dir, 'loose', 'site'))
  const daemon = await open()
  const projects = await Promise.all([shop, blog].map((path) => daemon.call<{ id: string }>('action.run', { id: 'project.create', params: { path } })))
  const trees = await Promise.all([shop, blog, loose].map(async (cwd) => treeOf(await start(daemon, { cwd, title: 'Fix it', options: { worktrees: true } }))!))
  expect(dirname(trees[0]!.path)).toBe(join(dir, 'worktrees', projects[0]!.id))
  expect(dirname(trees[1]!.path)).toBe(join(dir, 'worktrees', projects[1]!.id))
  // In no project: by its folder's name, as before.
  expect(dirname(trees[2]!.path)).toBe(join(dir, 'worktrees', 'site'))
  await daemon.close()
})

it('deletes the worktrees a previous process was deleting when it ended, and says when it can\'t', async () => {
  const repo = join(dir, 'worktrees', 'app')
  await mkdir(join(repo, '.fix-a1b2c3.removing-0badf00d', 'node_modules'), { recursive: true })
  await mkdir(join(repo, 'in-use-d4e5f6'), { recursive: true })
  // One it can't delete: a folder in it that can't be written to.
  const stuck = join(repo, '.stuck-f00f00.removing-12345678')
  await mkdir(join(stuck, 'locked'), { recursive: true })
  await writeFile(join(stuck, 'locked', 'file'), 'x')
  await chmod(join(stuck, 'locked'), 0o555)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  let daemon: TestDaemon
  try {
    daemon = await open()
    await daemon.until(async () => !existsSync(join(repo, '.fix-a1b2c3.removing-0badf00d')), 'the one half deleted')
    await daemon.until(() => logged.mock.calls.some((call) => String(call[0]).includes(`deleting ${stuck} failed`)), 'the stuck one logged')
    expect(existsSync(join(repo, 'in-use-d4e5f6'))).toBe(true)
  } finally {
    logged.mockRestore()
    await chmod(join(stuck, 'locked'), 0o755)
  }
  // Tried again the next time.
  const again = await daemon.restart()
  await again.until(async () => !existsSync(stuck), 'the stuck one deleted')
  await again.close()
})

it("deletes a merged branch when archiving removes its worktree, and makes it again where it was when unarchived", async () => {
  const git = repository()
  const daemon = await open()
  const thread = await start(daemon, { cwd: dir, title: 'Merged', options: { worktrees: true } })
  const tree = treeOf(thread)!
  writeFileSync(join(tree.path, 'work.md'), 'work\n')
  execFileSync('git', ['-C', tree.path, 'add', 'work.md'])
  execFileSync('git', ['-C', tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'work'])
  const tip = execFileSync('git', ['-C', tree.path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  // Merged into main, and main moved on since.
  git('merge', '-q', '--ff-only', tree.branch)
  writeFileSync(join(dir, 'later.md'), 'later\n')
  git('add', 'later.md'); git('commit', '-q', '-m', 'later')
  expect(await archive(daemon, thread.id)).toEqual({ notes: { worktrees: `Removed the worktree ${tree.path}; branch ${tree.branch} deleted (merged).` } })
  expect(git('branch', '--list', tree.branch)).toBe('')
  expect(treeOf(await find(daemon, thread.id))).toMatchObject({ removed: true, commit: tip })
  await daemon.call('thread.unarchive', { thread: thread.id })
  expect(git('rev-parse', tree.branch)).toBe(tip)
  expect(existsSync(join(tree.path, 'work.md'))).toBe(true)
  expect(treeOf(await find(daemon, thread.id))).toEqual({ path: tree.path, branch: tree.branch, root: tree.root, base: tree.base })
  await daemon.close()
})

it("keeps an unmerged branch when archiving removes its worktree, and deletes it as the daemon starts once it's merged", async () => {
  const git = repository()
  const first = await open()
  const thread = await start(first, { cwd: dir, title: 'Unfinished', options: { worktrees: true } })
  const tree = treeOf(thread)!
  writeFileSync(join(tree.path, 'wip.md'), 'wip\n')
  execFileSync('git', ['-C', tree.path, 'add', 'wip.md'])
  execFileSync('git', ['-C', tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'wip'])
  expect(await archive(first, thread.id)).toEqual({ notes: { worktrees: `Removed the worktree ${tree.path}; branch ${tree.branch} kept: not merged.` } })
  expect(git('branch', '--list', tree.branch)).toContain(tree.branch)
  // Merged later, by hand, while the daemon is stopped: gone the next time it starts.
  const daemon = await first.restart({ whileStopped: () => git('merge', '-q', '--ff-only', tree.branch) })
  await daemon.until(() => git('branch', '--list', tree.branch) === '', 'the merged branch deleted')
  await daemon.close()
})

/** An extension saying a thread's branch was merged, as GitHub does: `teller.merged`. */
const teller = defineDaemonExtension({
  name: 'teller',
  setup(superego) { superego.method('teller.merged', (params) => superego.dispatch(MERGED, params) as Promise<Json>) },
})

it("deletes a branch said merged elsewhere (a squash merge), unless it moved on since; an archived one's at once", async () => {
  repository()
  const daemon = await open([teller])
  const tell = (params: { thread: string; commit: string }) => daemon.call('teller.merged', params)
  const commit = (path: string, file: string) => {
    writeFileSync(join(path, file), `${file}\n`)
    execFileSync('git', ['-C', path, 'add', file])
    execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', file])
    return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
  // Said merged at its tip: deleted with its worktree, though main never had its commits.
  const squashed = await start(daemon, { cwd: dir, title: 'Squashed', options: { worktrees: true } })
  const one = treeOf(squashed)!
  const tip = commit(one.path, 'one.md')
  await tell({ thread: squashed.id, commit: tip })
  expect(treeOf(await find(daemon, squashed.id))?.merged).toBe(tip)
  expect(await archive(daemon, squashed.id)).toEqual({ notes: { worktrees: `Removed the worktree ${one.path}; branch ${one.branch} deleted (merged).` } })
  expect(git('branch', '--list', one.branch)).toBe('')

  // Committed to after what was merged: kept.
  const more = await start(daemon, { cwd: dir, title: 'More after', options: { worktrees: true } })
  const two = treeOf(more)!
  const merged = commit(two.path, 'two.md')
  await tell({ thread: more.id, commit: merged })
  commit(two.path, 'after.md')
  expect(await archive(daemon, more.id)).toEqual({ notes: { worktrees: `Removed the worktree ${two.path}; branch ${two.branch} kept: not merged.` } })

  // Archived, its branch kept, then said merged: deleted then.
  const later = await start(daemon, { cwd: dir, title: 'Merged later', options: { worktrees: true } })
  const three = treeOf(later)!
  const end = commit(three.path, 'three.md')
  expect((await archive(daemon, later.id)).notes.worktrees).toContain('kept: not merged')
  expect(await tell({ thread: later.id, commit: end })).toEqual({ branch: `branch ${three.branch} deleted (merged)` })
  expect(git('branch', '--list', three.branch)).toBe('')

  // A thread without a worktree has nothing to say it of.
  const plain = await start(daemon, { cwd: dir, title: 'Plain' })
  await expect(tell({ thread: plain.id, commit: end })).rejects.toThrow(/no worktree/)
  await daemon.close()
})

it("takes a branch said merged only from an extension: not from an agent's shell, the command line or a window", async () => {
  const git = repository()
  const daemon = await open()
  const thread = await start(daemon, { cwd: dir, title: 'Unmerged', options: { worktrees: true } })
  const tree = treeOf(thread)!
  writeFileSync(join(tree.path, 'work.md'), 'work\n')
  execFileSync('git', ['-C', tree.path, 'add', 'work.md'])
  execFileSync('git', ['-C', tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'work'])
  const tip = execFileSync('git', ['-C', tree.path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  // Its agent, in its own shell: `superego do worktrees.merged --thread … --commit <its tip>`.
  const shell = await connectSocket(daemon.socket)
  try {
    await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
    await expect(shell.peer.call('action.run', { id: MERGED, params: { thread: thread.id, commit: tip }, exposure: 'cli' })).rejects.toMatchObject({ kind: 'not_exposed' })
    await expect(shell.peer.call('action.run', { id: MERGED, params: { thread: thread.id, commit: tip } })).rejects.toMatchObject({ kind: 'forbidden' })
  } finally { shell.socket.destroy() }
  // A window, or the user's command line, as any client.
  await expect(daemon.dispatch(MERGED, { thread: thread.id, commit: tip })).rejects.toMatchObject({ kind: 'forbidden' })
  expect(treeOf(await find(daemon, thread.id))?.merged).toBeUndefined()
  expect((await archive(daemon, thread.id)).notes.worktrees).toContain('kept: not merged')
  expect(git('branch', '--list', tree.branch)).toContain(tree.branch)
  await daemon.close()
})

it("says how a thread's worktree stands: its branch, what it changed, ahead, merged (fast-forward or said merged elsewhere), removed", async () => {
  const git = repository()
  const daemon = await open([teller])
  const status = (thread: string) => daemon.call<WorktreeStatus | null>(STATUS, { thread })
  const commit = (path: string, file: string, lines: string) => {
    writeFileSync(join(path, file), lines)
    execFileSync('git', ['-C', path, 'add', file])
    execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', file])
    return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  }
  const none = { files: [], added: 0, removed: 0 }
  // No worktree of its own: null.
  expect(await status((await start(daemon, { cwd: dir })).id)).toBeNull()

  // Fresh: nothing of its own, so not merged.
  const landed = await start(daemon, { cwd: dir, title: 'Landed', options: { worktrees: true } })
  const tree = treeOf(landed)!
  expect(await status(landed.id)).toEqual({ branch: tree.branch, path: tree.path, removed: false, merged: false, ahead: 0, changes: none, tip: git('rev-parse', 'HEAD') })
  // Its work, committed: ahead, with what it changed; main moving on meanwhile isn't counted.
  const work = commit(tree.path, 'a.md', 'one\ntwo\n')
  commit(dir, 'main.md', 'main\n')
  expect(await status(landed.id)).toEqual({
    branch: tree.branch, path: tree.path, removed: false, merged: false, ahead: 1, tip: work,
    changes: { files: [{ path: 'a.md', added: 2, removed: 0 }], added: 2, removed: 0 },
  })
  // Rebased onto main and fast-forwarded into it: merged, still saying what it changed.
  execFileSync('git', ['-C', tree.path, 'rebase', '-q', git('rev-parse', 'HEAD')])
  git('merge', '-q', '--ff-only', tree.branch)
  expect(await status(landed.id)).toMatchObject({ merged: true, ahead: 0, changes: { files: [{ path: 'a.md', added: 2, removed: 0 }] } })
  // Archived: removed, its branch deleted, and still merged.
  await archive(daemon, landed.id)
  expect(await status(landed.id)).toMatchObject({ removed: true, merged: true, ahead: 0 })

  // Squashed elsewhere: merged once an extension says so, though still ahead.
  const squashed = await start(daemon, { cwd: dir, title: 'Squashed', options: { worktrees: true } })
  const tip = commit(treeOf(squashed)!.path, 'b.md', 'b\n')
  expect(await status(squashed.id)).toMatchObject({ merged: false, ahead: 1 })
  await daemon.call('teller.merged', { thread: squashed.id, commit: tip })
  expect(await status(squashed.id)).toMatchObject({ merged: true, ahead: 1, changes: { files: [{ path: 'b.md', added: 1, removed: 0 }], added: 1 } })

  // A detached main checkout has no main branch to be ahead of: an answer. A repository git can't read: an error.
  git('checkout', '-q', '--detach')
  expect(await status(squashed.id)).toMatchObject({ ahead: 0, merged: true })
  renameSync(join(dir, '.git'), join(dir, '.git-away'))
  await expect(status(squashed.id)).rejects.toThrow()
  renameSync(join(dir, '.git-away'), join(dir, '.git'))
  await daemon.close()
})

it("starts a worktree from a ref asked for (another machine's main, mirrored), which stands for its main branch; refuses one that isn't there", async () => {
  const git = repository()
  const commit = (path: string, file: string) => {
    writeFileSync(join(path, file), `${file}\n`)
    execFileSync('git', ['-C', path, 'add', file])
    execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', file])
    return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  }
  // The lead's main as a mirror leaves it: a ref of its own a commit ahead of this checkout's own main.
  const mirror = 'refs/superego/mirrors/d1/main'
  const own = git('rev-parse', 'HEAD')
  git('checkout', '-q', '-b', 'elsewhere')
  const lead = commit(dir, 'lead.md')
  git('checkout', '-q', '-')
  git('update-ref', mirror, lead)
  git('branch', '-q', '-D', 'elsewhere')
  const daemon = await open()
  const status = (thread: string) => daemon.call<WorktreeStatus>(STATUS, { thread })

  const lane = await start(daemon, { cwd: dir, title: 'Lane', options: { worktrees: { base: mirror } } })
  const tree = treeOf(lane)!
  expect(tree).toMatchObject({ base: lead, onto: mirror })
  expect(existsSync(join(tree.path, 'lead.md'))).toBe(true)
  // Ahead of, and merged into, the ref it started from: not this checkout's main, which it's ahead of by the lead's commit too.
  expect(await status(lane.id)).toMatchObject({ tip: lead, ahead: 0, merged: false })
  const done = commit(tree.path, 'lane.md')
  expect(await status(lane.id)).toMatchObject({ tip: done, ahead: 1, merged: false, changes: { files: [{ path: 'lane.md', added: 1, removed: 0 }] } })
  // Landed on the lead's machine, and mirrored back: merged.
  git('update-ref', mirror, done)
  expect(await status(lane.id)).toMatchObject({ tip: done, ahead: 0, merged: true })
  expect(git('rev-parse', 'HEAD')).toBe(own)
  expect((await status(lane.id)).problem).toBeUndefined()

  // The ref it started from gone: said, and never measured against this checkout's main instead, which has its work.
  const more = commit(tree.path, 'more.md')
  git('update-ref', '-d', mirror)
  git('merge', '-q', '--ff-only', more)
  expect(await status(lane.id)).toMatchObject({ tip: more, ahead: 0, merged: false, problem: `${mirror}, which it started from, is gone from ${tree.root}: what it's ahead of and whether it's merged can't be told` })
  // Archived meanwhile: its branch kept, not taken for merged.
  expect((await archive(daemon, lane.id)).notes.worktrees).toContain(`branch ${tree.branch} kept: not merged`)
  expect(git('branch', '--list', tree.branch)).toContain(tree.branch)

  // A ref that isn't there: refused, never started from HEAD instead; nothing left behind.
  await expect(start(daemon, { cwd: dir, title: 'Nowhere', options: { worktrees: { base: 'nowhere/main' } } })).rejects.toThrow(/No nowhere\/main in/)
  await expect(start(daemon, { cwd: dir, title: 'Dash', options: { worktrees: { base: '--orphan' } } })).rejects.toThrow(/No --orphan in/)
  expect((await listed(daemon)).map((t) => t.title)).toEqual([])
  await daemon.close()
})

it("takes its worktree and branch back when a later extension refuses the thread", async () => {
  const git = repository()
  const refuses = defineDaemonExtension({ name: 'refuses', setup(superego) { superego.thread({ starting() { throw new RpcError('refused', 'Not today') } }) } })
  const daemon = await open([refuses])
  await expect(start(daemon, { cwd: dir, title: 'Doomed', options: { worktrees: true } })).rejects.toThrow(/Not today/)
  expect(await listed(daemon)).toEqual([])
  expect(git('branch', '--list', `${daemon.app.id}/*`)).toBe('')
  expect(git('worktree', 'list').split('\n')).toHaveLength(1)
  await daemon.close()
})

it("gives a profile's threads worktrees through its options, unless a thread is started otherwise", async () => {
  repository()
  mkdirSync(join(dir, '.superego', 'profiles', 'default'), { recursive: true })
  writeFileSync(join(dir, '.superego', 'profiles', 'default', 'profile.ts'), "export default { options: { worktrees: true } }\n")
  const daemon = await open([], { dataDir: join(dir, 'data') })
  await daemon.call('profile.allow', { cwd: dir })
  expect(treeOf(await start(daemon, { cwd: dir, title: 'From the profile' }))?.branch).toMatch(new RegExp(`^${daemon.app.id}/from-the-profile-`))
  expect(treeOf(await start(daemon, { cwd: dir, title: 'In place', options: { worktrees: false } }))).toBeUndefined()
  await daemon.close()
})

it("leaves a thread's worktree its own when it's forked: the fork works in it, and archiving the fork keeps it", async () => {
  repository()
  // A profile that gives its threads worktrees: not a fork, which works where the original does.
  mkdirSync(join(dir, '.superego', 'profiles', 'default'), { recursive: true })
  writeFileSync(join(dir, '.superego', 'profiles', 'default', 'profile.ts'), "export default { options: { worktrees: true } }\n")
  const daemon = await open([], { dataDir: join(dir, 'data'), model: 'echo' })
  await daemon.call('profile.allow', { cwd: dir })
  const thread = await start(daemon, { cwd: dir, title: 'Tree', prompt: 'one' })
  const tree = treeOf(thread)!
  await daemon.call('thread.read', { thread: thread.id, wait: true })
  const { value } = await daemon.call<{ value: { entries: { id: number; kind: string }[] } }>('thread.watch', { thread: thread.id })
  const { thread: id } = await daemon.call<{ thread: string }>('thread.fork', { thread: thread.id, at: value.entries.at(-1)!.id })
  const fork = (await find(daemon, id))!
  expect(fork.cwd).toBe(tree.path)
  expect(treeOf(fork)).toBeUndefined()
  expect((await archive(daemon, id)).notes).toEqual({})
  expect(existsSync(tree.path)).toBe(true)
  expect(treeOf(await find(daemon, thread.id))).toEqual(tree)
  // The original's archiving still takes it.
  expect((await archive(daemon, thread.id)).notes.worktrees).toMatch(/^Removed the worktree /)
  expect(existsSync(tree.path)).toBe(false)
  await daemon.close()
})

it("hands a thread in a worktree, on its project's profile, off to a fresh one that takes the worktree over", async () => {
  repository()
  // Untracked, the project's profile isn't in the worktree: the fresh one runs the old one's all the same.
  mkdirSync(join(dir, '.superego', 'profiles', 'default'), { recursive: true })
  writeFileSync(join(dir, '.superego', 'profiles', 'default', 'profile.ts'), "export default { options: { worktrees: true } }\n")
  const daemon = await open([], { dataDir: join(dir, 'data'), model: 'echo' })
  await daemon.call('profile.allow', { cwd: dir })
  const thread = await start(daemon, { cwd: dir, title: 'Tree', prompt: 'one' })
  const tree = treeOf(thread)!
  await daemon.call('thread.read', { thread: thread.id, wait: true })
  const { thread: id } = await daemon.call<{ thread: string }>('thread.handoff', { thread: thread.id })
  const fresh = (await find(daemon, id))!
  expect(fresh).toMatchObject({ cwd: tree.path, profile: thread.profile })
  expect(treeOf(fresh)).toEqual(tree)
  expect(treeOf(await find(daemon, thread.id))).toBeUndefined()
  await daemon.close()
})

it("brings a thread back without its worktree when there's no checkout to restore it from", async () => {
  repository()
  const daemon = await open()
  const thread = await start(daemon, { cwd: dir, title: 'Orphan', options: { worktrees: true } })
  expect(Object.values((await archive(daemon, thread.id)).notes)[0]).toMatch(/^Removed the worktree/)
  // Its main checkout is no repository any more: nothing to put it back from, so it comes back without rather than refusing.
  rmSync(join(dir, '.git'), { recursive: true, force: true })
  await daemon.call('thread.unarchive', { thread: thread.id })
  expect((await find(daemon, thread.id))!.archived).toBeUndefined()
  expect(treeOf(await find(daemon, thread.id))).toMatchObject({ removed: true })
  await daemon.close()
})

it.each(['cwd', 'server argument', 'late write', 'failed inspection'])('keeps a worktree without signalling: %s', async (scenario) => {
  repository()
  const daemon = await open()
  const thread = await start(daemon, { cwd: dir, options: { worktrees: true } })
  const tree = treeOf(thread)!
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const script = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  script('ps', `echo '999999 999999 node ${scenario === 'server argument' ? join(tree.path, 'server.js') : 'other'}'`)
  script('lsof', scenario === 'failed inspection' ? 'exit 2' : scenario === 'late write' ? `echo new > '${tree.path}/late'; echo p999999; echo n/` : `echo p999999; echo 'n${scenario === 'cwd' ? tree.path : dir}'`)
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw new Error('No signals') })
  try {
    const result = await archive(daemon, thread.id)
    expect(kill).not.toHaveBeenCalled()
    expect(result.notes.worktrees).toMatch(/^Kept the worktree/)
    expect(existsSync(tree.path)).toBe(true)
    if (scenario === 'late write') {
      expect(result.notes.worktrees).toContain('uncommitted changes')
      expect(existsSync(join(tree.path, 'late'))).toBe(true)
    }
  } finally {
    kill.mockRestore()
    vi.unstubAllEnvs()
    await daemon.close()
  }
})

it("is removed when the thread tools archive a thread, a thread's own only once its turn ends", async () => {
  const git = repository()
  writeFileSync(join(dir, '.gitignore'), '*\n!readme.md\n!.gitignore\n')
  git('add', '.'); git('commit', '-q', '-m', 'ignore')
  const { default: threadTools } = await import('@superegotools/thread-tools/daemon')
  const first = await open([threadTools])
  const child = await start(first, { cwd: dir, title: 'Child', options: { worktrees: true } })
  // The child archived, then itself; and it carries on in its worktree to the end of its turn.
  const daemon = await first.restart({ model: [
    callTool('thread_archive', { thread: child.id }), callTool('thread_archive'), callTool('bash', { command: 'ls' }), say('Done.'),
  ] })
  const self = await start(daemon, { cwd: dir, title: 'Self', options: { worktrees: true }, prompt: 'tidy up' })
  const selfTree = treeOf(self)!
  // What archiving itself did is said in it, as Superego's note.
  await daemon.until(async () => (await daemon.transcript(self.id)).includes(`Archived. Removed the worktree ${selfTree.path}; branch ${selfTree.branch} deleted (merged).`), 'its own archiving noted')
  const entries = await daemon.transcript(self.id)
  const childTree = treeOf(child)!
  expect(entries).toContain(`Archived [Child](thread:${child.id}). Removed the worktree ${childTree.path}; branch ${childTree.branch} deleted (merged).`)
  expect(entries).toContain('readme.md') // its worktree was still there for the rest of the turn
  expect(entries).toContain('Done.')
  // Both worktrees gone, and both branches, merged (nothing on them).
  for (const t of [child, self]) {
    expect(existsSync(treeOf(t)!.path)).toBe(false)
    expect(git('branch', '--list', treeOf(t)!.branch)).toBe('')
  }
  await daemon.close()
})

it('counts what a run left uncommitted in its worktree as the run ends, clean again once committed', async () => {
  repository()
  const daemon = await open([], { model: 'echo' })
  const thread = await start(daemon, { cwd: dir, title: 'Dirty work', options: { worktrees: true } })
  const tree = treeOf(thread)!
  expect(tree.dirty).toBeUndefined()
  // Changed and untracked files, made by "the agent" in its worktree: counted as its run ends.
  writeFileSync(join(tree.path, 'readme.md'), 'changed\n')
  writeFileSync(join(tree.path, 'notes.md'), 'new\n')
  await daemon.send(thread.id, 'Go on')
  await daemon.until(async () => treeOf(await find(daemon, thread.id))?.dirty === 2, 'two files uncommitted')
  // Committed: clean, and the count gone.
  const git = (...args: string[]) => execFileSync('git', ['-C', tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' })
  git('add', '.'); git('commit', '-q', '-m', 'work')
  await daemon.send(thread.id, 'Again')
  await daemon.until(async () => !('dirty' in (treeOf(await find(daemon, thread.id)) ?? {})), 'clean')
  await daemon.close()
})

it('keeps the original checkout for an unarchived fork even without a shell', async () => {
  repository()
  let entered!: () => void, release!: () => void
  const paused = new Promise<void>(resolve => { entered = resolve })
  const released = new Promise<void>(resolve => { release = resolve })
  const daemon = await open([defineDaemonExtension({ name: 'pause', setup(s) {
    s.beforeSend(async ({ text }) => { if (text === 'wait') { entered(); await released } })
  } })], { model: 'echo' })
  try {
    const owner = await start(daemon, { cwd: dir, options: { worktrees: true }, prompt: 'one' })
    await daemon.call('thread.read', { thread: owner.id, wait: true })
    const { value } = await daemon.call<{ value: { entries: { id: number }[] } }>('thread.watch', { thread: owner.id })
    const { thread } = await daemon.call<{ thread: string }>('thread.fork', { thread: owner.id, at: value.entries.at(-1)!.id })
    const send = daemon.call('thread.send', { thread, text: 'wait' })
    await paused
    expect((await archive(daemon, owner.id)).notes.worktrees).toContain('another thread')
    expect(existsSync(owner.cwd)).toBe(true)
    expect(await daemon.call('storage.removeWorktrees', {})).toMatchObject({ removed: 0 })
    expect(existsSync(owner.cwd)).toBe(true)
    release()
    await send
    await daemon.call('thread.read', { thread, wait: true })
  } finally { release(); await daemon.close() }
})

it.each(['archive', 'storage'])('keeps a checkout used through a symlinked descendant during %s', async cleanup => {
  repository()
  const daemon = await open()
  try {
    const owner = await start(daemon, { cwd: dir, options: { worktrees: true } })
    const bin = join(dir, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'ps'), '#!/bin/sh\necho other\n', { mode: 0o755 })
    await writeFile(join(bin, 'lsof'), '#!/bin/sh\necho n/\n', { mode: 0o755 })
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
    const alias = join(dir, 'alias')
    await mkdir(join(owner.cwd, 'child'))
    await symlink(owner.cwd, alias, 'dir')
    const cwd = join(alias, 'child')
    if (cleanup === 'storage') {
      const dirty = join(owner.cwd, 'keep')
      await writeFile(dirty, 'temporary')
      await archive(daemon, owner.id)
      await rm(dirty)
    }
    expect((await start(daemon, { cwd })).cwd).toBe(cwd)
    if (cleanup === 'archive') expect((await archive(daemon, owner.id)).notes.worktrees).toContain('another thread')
    else expect(await daemon.call('storage.removeWorktrees', {})).toMatchObject({ removed: 0, errors: [{ message: expect.stringContaining('another thread') }] })
    expect(existsSync(cwd)).toBe(true)
  } finally { vi.unstubAllEnvs(); await daemon.close() }
})
