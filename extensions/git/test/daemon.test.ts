// git's daemon half against a real daemon: the changes in a thread's folder as reads (the files listed, then the patches
// of those asked for, and the whole diff grouped by intent), and Changes told to the agent while the machine has git
// on. Then a folder of many changed files and a 20,000-line one (huge.ts): listed and a file's patch read, the daemon
// answering all along.
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ActionInfo, Pane, ThreadInfo } from '@superegotools/protocol'
import { defineDaemonExtension, IntentCache } from '@superegotools/daemon'
import type { IntentsAnswer } from '@superegotools/protocol'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import git from '../src/daemon.ts'
import { listsHuge } from './huge.ts'
import { baseLabel, BASES_OF, changesLabel, DIFF, INTENTS, MAX_PATCH, PATCHES, type Base, type BaseChoice, type Changes, type Patches } from '../src/shared.ts'

/** What a thread's resolver of `@changes:` calls one, and says of a mention (the Mentions extension asks it so as a message is sent). */
const asker = defineDaemonExtension({
  name: 'asker',
  setup(superego) {
    superego.method('asker.changes', async ({ thread, id }) => {
      const resolve = superego.mentionResolver('changes', await superego.threads.get(String(thread)))
      return resolve ? `${resolve.noun}: ${(await resolve({ ref: `@changes:${String(id)}`, id: String(id) })) ?? 'nothing'}` : 'no resolver'
    })
  },
})

describe("a thread's changes, by git, from the base asked for", () => {
  // One repository for these: main, then a branch off it with one commit pushed to its upstream and one not, a staged
  // edit, an unstaged one and a new file; and main checked out in a worktree beside it, with an edit.
  let daemon: TestDaemon
  let repo: string
  let thread: ThreadInfo
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  const at = (ref: string) => run('rev-parse', ref).toString().trim()
  const changes = async (base?: Base, id = thread.id) => {
    const got = await daemon.call<Changes>(DIFF, { thread: id, ...(base ? { base } : {}) })
    if (!got.repo) throw new Error('not a repository')
    // Every file's patch, read as the pane reads them: a few at a time, against the commit listed.
    const { patches } = await daemon.call<Patches>(PATCHES, { thread: id, base: got.base, ref: got.ref, files: got.files.map((f) => ({ path: f.path })) })
    return { ...got, diff: patches.map((p) => p.patch ?? '').join('\n') }
  }
  beforeAll(async () => {
    daemon = await testDaemon({ extensions: [git, asker] })
    repo = join(daemon.dataDir, 'repo')
    await mkdir(repo)
    const commit = async (file: string, text: string) => { await writeFile(join(repo, file), text); run('add', file); run('commit', '-q', '-m', file) }
    run('init', '-q', '-b', 'main')
    await commit('main.md', 'main\n')
    run('checkout', '-q', '-b', 'feature')
    await commit('pushed.md', 'pushed\n')
    run('remote', 'add', 'origin', join(daemon.dataDir, 'nowhere'))
    run('update-ref', 'refs/remotes/origin/feature', 'HEAD')
    run('branch', '-q', '--set-upstream-to', 'origin/feature')
    await commit('unpushed.md', 'unpushed\n')
    await writeFile(join(repo, 'main.md'), 'staged\n'); run('add', 'main.md')
    await writeFile(join(repo, 'pushed.md'), 'unstaged\n')
    await writeFile(join(repo, 'new.md'), 'new\n')
    thread = await daemon.thread(undefined, { cwd: repo })
  }, 20_000) // As long as a test has: a daemon to start, a dozen git commands
  afterAll(async () => { await daemon.close() })

  it("off main, the branch's work by default: every commit since main, and what isn't committed yet", async () => {
    const branch = await changes()
    expect(branch).toMatchObject({ base: 'branch', ref: at('main'), untracked: ['new.md'] })
    expect(branch.bases).toEqual([{ base: 'uncommitted' }, { base: 'staged' }, { base: 'branch', branch: 'main' }, { base: 'upstream', branch: 'origin/feature' }])
    expect(branch.bases.map(baseLabel)).toEqual(['Uncommitted', 'Staged', 'Since main', 'Since origin/feature'])
    expect(branch.files).toEqual([
      { path: 'main.md', change: 'modified', additions: 1, deletions: 1 },
      { path: 'pushed.md', change: 'added', additions: 1, deletions: 0 },
      { path: 'unpushed.md', change: 'added', additions: 1, deletions: 0 },
    ])
    expect(branch).toMatchObject({ additions: 3, deletions: 1 })
    for (const line of ['+unpushed', '+staged', '+unstaged']) expect(branch.diff).toContain(line)
    // Its hunks only: git's head left out.
    expect(branch.diff).not.toContain('+++ b/')
    expect(await changes('branch')).toEqual(branch)
  })

  it('groups the changes by intent, reading their whole diff: a grouping kept for it answers at once, without asking a model', async () => {
    const whole = (...args: string[]) => run('diff', '-M', '--no-color', '--no-ext-diff', ...args).toString()
    const branch = whole(at('main'))
    const intents = [{ title: 'Edit the notes', why: 'They said too little.', hunks: ['f0h0'] }, { title: 'Other changes', why: '', hunks: ['f1h0', 'f2h0'] }]
    const dir = join(daemon.dataDir, 'extensions', 'git', 'intents')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${IntentCache.key(`${thread.provider}/${thread.model}`, branch)}.json`), JSON.stringify({ intents, model: 'anthropic/claude-haiku', at: 1 }))
    expect(await daemon.call<IntentsAnswer>(INTENTS, { thread: thread.id })).toEqual({ state: 'grouped', diff: branch, intents, model: 'anthropic/claude-haiku', cached: true })
    // Another base is another diff: nothing kept, and no model asked until the user says to group (the test's scripted
    // model then refusing a side call).
    // The file git doesn't track yet isn't in what a model would be sent.
    expect(branch).not.toContain('new.md')
    const staged = whole('--cached', at('HEAD'))
    expect(await daemon.call<IntentsAnswer>(INTENTS, { thread: thread.id, base: 'staged' })).toEqual({ state: 'ungrouped', diff: staged, model: `${thread.provider}/${thread.model}` })
    await expect(daemon.call(INTENTS, { thread: thread.id, base: 'staged', group: true })).rejects.toMatchObject({ kind: 'scripted' })
  })

  it('the uncommitted, the staged, and since the upstream', async () => {
    const uncommitted = await changes('uncommitted')
    expect(uncommitted).toMatchObject({ base: 'uncommitted', ref: at('HEAD'), untracked: ['new.md'] })
    for (const line of ['-main', '+staged', '-pushed', '+unstaged']) expect(uncommitted.diff).toContain(line)
    expect(uncommitted.diff).not.toContain('unpushed')

    const staged = await changes('staged')
    expect(staged).toMatchObject({ base: 'staged', ref: at('HEAD'), untracked: [] })
    expect(staged.diff).toContain('+staged')
    expect(staged.diff).not.toContain('unstaged')

    const upstream = await changes('upstream')
    expect(upstream).toMatchObject({ base: 'upstream', ref: at('origin/feature'), untracked: ['new.md'] })
    for (const line of ['+unpushed', '+staged', '-pushed', '+unstaged']) expect(upstream.diff).toContain(line)
    expect(upstream.diff).not.toContain('+pushed')
  })

  it('on main, the uncommitted by default, and neither a branch nor an upstream to offer: asked for one, the default', async () => {
    const main = join(daemon.dataDir, 'main')
    run('worktree', 'add', '-q', main, 'main')
    await writeFile(join(main, 'main.md'), 'edited\n')
    const onMain = await daemon.thread(undefined, { cwd: main })
    for (const base of [undefined, 'branch', 'upstream'] as const) {
      const got = await changes(base, onMain.id)
      expect(got).toMatchObject({ base: 'uncommitted', bases: [{ base: 'uncommitted' }, { base: 'staged' }] })
      expect(got.diff).toContain('+edited')
    }
  })

  it('offers its bases to @changes:, and names a @changes mention to the agent: which, and how to read them', async () => {
    const bases = await daemon.call<BaseChoice[]>(BASES_OF, { thread: thread.id })
    expect(bases.map(changesLabel)).toEqual(['Uncommitted changes', 'Staged changes', 'Changes since main', 'Changes since origin/feature'])
    const said = (id: string) => daemon.call<string>('asker.changes', { thread: thread.id, id })
    const untracked = 'and `git ls-files --others --exclude-standard` for the files not tracked yet.'
    expect(await said('staged')).toBe("diff: the staged changes in this thread's folder (the index against HEAD). Read them with `git diff --relative --cached` there.")
    expect(await said('uncommitted')).toBe(`diff: the uncommitted changes in this thread's folder (the working tree against HEAD). Read them with \`git diff --relative HEAD\` there, ${untracked}`)
    const main = at('main')
    expect(await said('branch')).toBe(`diff: the changes in this thread's folder since it left main (the working tree against their merge base, ${main.slice(0, 12)}). Read them with \`git diff --relative ${main}\` there, ${untracked}`)
    expect(await said('upstream')).toContain('since it left origin/feature')
    expect(await said('yesterday')).toBe('diff: nothing')
    const plain = await daemon.thread()
    expect(await daemon.call<BaseChoice[]>(BASES_OF, { thread: plain.id })).toEqual([])
    expect(await daemon.call<string>('asker.changes', { thread: plain.id, id: 'staged' })).toBe('diff: nothing')
  })

  it("is a read, not an action; a folder that isn't a repository says so, and a base there isn't is refused", async () => {
    expect(daemon.extensions.map((e) => e.name)).toContain('git')
    expect((await daemon.call<ActionInfo[]>('action.list')).map((a) => a.id)).not.toContain(DIFF)
    const plain = await daemon.thread()
    expect(await daemon.call<Changes>(DIFF, { thread: plain.id })).toEqual({ repo: false })
    await expect(daemon.call(DIFF, { thread: thread.id, base: 'yesterday' })).rejects.toThrow()
  })
})

it('reads an untracked file only as asked, and only one git lists: its text added, or a note of why not', async () => {
  const daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'new')
  await mkdir(join(repo, 'src'), { recursive: true })
  await mkdir(join(repo, 'lib'))
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, '.gitignore'), 'secret.env\n')
  await writeFile(join(repo, '.gitattributes'), 'api.ts linguist-generated\n')
  await writeFile(join(repo, 'a.md'), 'a\n')
  await writeFile(join(repo, 'cached.md'), 'cached\n')
  run('add', '.'); run('commit', '-qm', 'start')
  await writeFile(join(repo, 'a.md'), 'b\n')
  run('rm', '-q', '--cached', 'cached.md')
  await writeFile(join(repo, 'secret.env'), 'KEY=1\n')
  await writeFile(join(daemon.dataDir, 'outside.md'), 'outside\n')
  await writeFile(join(repo, 'src', '[x]*.md'), 'one\r\ntwo')
  await writeFile(join(repo, 'api.ts'), 'export {}\n')
  await writeFile(join(repo, 'empty.md'), '')
  await writeFile(join(repo, 'logo.png'), Buffer.from([137, 80, 0, 1]))
  await writeFile(join(repo, 'huge.log'), 'x'.repeat(MAX_PATCH + 1))
  await writeFile(join(repo, 'lines.log'), '\n'.repeat(MAX_PATCH - 1))
  await writeFile(join(repo, 'locked.md'), 'locked\n', { mode: 0o000 })
  await symlink(join(daemon.dataDir, 'outside.md'), join(repo, 'link.md'))
  await writeFile(join(repo, 'gone.md'), 'gone\n')
  await writeFile(join(repo, 'added.md'), 'added\n')
  execFileSync('git', ['-C', join(repo, 'lib'), 'init', '-q'])
  await writeFile(join(repo, 'lib', 'x.md'), 'x\n')
  const thread = await daemon.thread(undefined, { cwd: repo })

  // Listed by path alone, none of them read: the locked one says nothing yet.
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const got = await daemon.call<Changes>(DIFF, { thread: thread.id })
  if (!got.repo) throw new Error('not a repository')
  expect(got.files.map((f) => [f.path, f.change])).toEqual([['a.md', 'modified'], ['cached.md', 'removed']])
  expect(got).toMatchObject({ additions: 1, deletions: 2, generated: ['api.ts'] })
  expect(got.untracked).toEqual(['added.md', 'api.ts', 'empty.md', 'gone.md', 'huge.log', 'lib/', 'lines.log', 'link.md', 'locked.md', 'logo.png', 'src/[x]*.md'])
  expect(error).not.toHaveBeenCalled()

  // Changed since: one deleted, one added to the index.
  await rm(join(repo, 'gone.md'))
  run('add', 'added.md')
  const ask = async (paths: string[], base: Base = 'uncommitted') => (await daemon.call<Patches>(PATCHES, {
    thread: thread.id, base, ref: got.ref, files: [{ path: 'a.md' }, ...paths.map((path) => ({ path, untracked: true }))],
  })).patches
  const tracked = { patch: '@@ -1 +1 @@\n-a\n+b' }
  const gone = { note: 'No longer an untracked file' }
  expect(await ask(got.untracked)).toEqual([
    tracked, gone, { patch: '@@ -0,0 +1,1 @@\n+export {}', additions: 1 }, { note: 'Empty file', additions: 0 }, gone, { tooLarge: true }, { note: 'A git repository of its own' },
    { tooLarge: true }, { note: 'Symbolic link' }, { note: "Couldn't read it: permission denied" }, { note: 'Binary file' },
    { patch: '@@ -0,0 +1,2 @@\n+one\r\n+two\n\\ No newline at end of file', additions: 2 },
  ])
  expect(error).toHaveBeenCalledWith('git: reading the untracked file locked.md failed:', expect.any(Error))
  error.mockRestore()
  // Never what git doesn't list: an ignored file, a tracked one, a folder, one by its full path or in another repository.
  expect(await ask(['secret.env', 'a.md', 'src', join(repo, 'api.ts'), 'lib/x.md'])).toEqual([tracked, gone, gone, gone, gone, gone])
  await expect(ask(['../outside.md'])).rejects.toThrow()
  // Staged stays what's staged.
  expect((await ask(['api.ts'], 'staged'))[1]).toEqual(gone)
  await daemon.close()
})

it("in a folder of a repository, lists, reads and groups only that folder's changes, all by their paths from it", async () => {
  const daemon = await testDaemon({ extensions: [git, asker] })
  const repo = join(daemon.dataDir, 'mono')
  await mkdir(join(repo, 'web', 'src'), { recursive: true })
  await mkdir(join(repo, 'website'))
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  const lines = (name: string) => Array.from({ length: 20 }, (_, i) => `${name} ${i}\n`).join('')
  await writeFile(join(repo, 'README.md'), 'root\n')
  await writeFile(join(repo, 'website', 'a.md'), 'beside\n')
  await writeFile(join(repo, 'web', 'app.ts'), 'app\n')
  await writeFile(join(repo, 'web', 'gen.ts'), 'gen\n')
  await writeFile(join(repo, 'web', '.gitattributes'), 'gen.ts linguist-generated\n')
  await writeFile(join(repo, 'moves-in.md'), lines('in'))
  await writeFile(join(repo, 'web', 'moves-out.md'), lines('out'))
  await writeFile(join(repo, 'web', 'moves.md'), lines('within'))
  run('add', '.'); run('commit', '-qm', 'start')
  await writeFile(join(repo, 'README.md'), 'root, changed\n')
  await writeFile(join(repo, 'website', 'a.md'), 'beside, changed\n')
  await writeFile(join(repo, 'outside.md'), 'outside\n')
  await writeFile(join(repo, 'web', 'README.md'), 'new here\n')
  await writeFile(join(repo, 'web', 'app.ts'), 'app, changed\n')
  await writeFile(join(repo, 'web', 'gen.ts'), 'gen, changed\n')
  run('mv', 'moves-in.md', 'web/moves-in.md')
  run('mv', 'web/moves-out.md', 'moves-out.md')
  run('mv', 'web/moves.md', 'web/src/moved.md')
  const thread = await daemon.thread(undefined, { cwd: join(repo, 'web') })

  // The root's README.md isn't this folder's: the new one here is listed. A rename across its edge is a file added or
  // removed here; within it, a rename.
  const got = await read(daemon, thread.id)
  expect(got.untracked).toEqual(['README.md'])
  expect(got.files).toEqual([
    { path: 'app.ts', change: 'modified', additions: 1, deletions: 1 },
    { path: 'gen.ts', change: 'modified', additions: 1, deletions: 1, generated: true },
    { path: 'moves-in.md', change: 'added', additions: 20, deletions: 0 },
    { path: 'moves-out.md', change: 'removed', additions: 0, deletions: 20 },
    { path: 'src/moved.md', previous: 'moves.md', change: 'renamed', additions: 0, deletions: 0 },
  ])
  expect(got).toMatchObject({ additions: 22, deletions: 22 })
  expect(got.patches.map((p) => p.patch?.split('\n')[1] ?? p)).toEqual(['-app', '-gen', '+in 0', '-out 0', { previous: 'moves.md' }])
  const staged = await read(daemon, thread.id, 'staged')
  expect(staged.files.map((f) => f.path)).toEqual(['moves-in.md', 'moves-out.md', 'src/moved.md'])

  // What's read stays the folder's too, whatever is asked for.
  const { patches } = await daemon.call<Patches>(PATCHES, { thread: thread.id, base: got.base, ref: got.ref, files: [
    { path: 'README.md', untracked: true }, { path: '../outside.md', untracked: true }, { path: '../README.md' },
  ] })
  expect(patches).toEqual([{ patch: '@@ -0,0 +1,1 @@\n+new here', additions: 1 }, { note: 'No longer an untracked file' }, {}])

  // By intent, and as `@changes:` has the agent read them: the same files by the same paths.
  const intents = await daemon.call<IntentsAnswer>(INTENTS, { thread: thread.id })
  expect([...intents.diff.matchAll(/^diff --git .* b\/(.*)$/gm)].map((m) => m[1])).toEqual(got.files.map((f) => f.path))
  expect(await daemon.call<string>('asker.changes', { thread: thread.id, id: 'uncommitted' })).toContain('`git diff --relative HEAD`')
  await daemon.close()
})

it('says a removed file is still on disk, git not tracking it: one row, its diff the removal, nothing of what it holds now', async () => {
  const daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'again')
  await mkdir(repo)
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'again.md'), 'was\n')
  await writeFile(join(repo, 'gone.md'), 'gone\n')
  run('add', '.'); run('commit', '-qm', 'start')
  run('rm', '-q', 'again.md', 'gone.md')
  await writeFile(join(repo, 'again.md'), 'private\n')
  const thread = await daemon.thread(undefined, { cwd: repo })
  const got = await read(daemon, thread.id)
  expect(got.untracked).toEqual([])
  expect(got.files).toEqual([
    { path: 'again.md', change: 'removed', additions: 0, deletions: 1, onDisk: true },
    { path: 'gone.md', change: 'removed', additions: 0, deletions: 1 },
  ])
  expect(got.patches).toEqual([{ patch: '@@ -1 +0,0 @@\n-was' }, { patch: '@@ -1 +0,0 @@\n-gone' }])
  expect((await daemon.call<IntentsAnswer>(INTENTS, { thread: thread.id })).diff).not.toContain('private')
  // Staged is the index alone.
  const staged = await read(daemon, thread.id, 'staged')
  expect(staged.files.map((f) => f.onDisk)).toEqual([undefined, undefined])
  expect(staged.patches).toEqual(got.patches)
  await daemon.close()
})

/** The changes in `thread`'s folder from `base`, each file's patch read as the pane reads them. */
async function read(daemon: TestDaemon, thread: string, base?: Base) {
  const got = await daemon.call<Changes>(DIFF, { thread, ...(base ? { base } : {}) })
  if (!got.repo) throw new Error('not a repository')
  const { patches } = await daemon.call<Patches>(PATCHES, { thread, base: got.base, ref: got.ref, files: got.files.map((f) => ({ path: f.path, ...(f.previous ? { previous: f.previous } : {}) })) })
  return { ...got, patches }
}

it('measures a repository with no commits yet from nothing', async () => {
  const daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'fresh')
  await mkdir(repo)
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'])
  await writeFile(join(repo, 'first.md'), 'first\n')
  execFileSync('git', ['-C', repo, 'add', 'first.md'])
  await writeFile(join(repo, 'first.md'), 'second\n')
  const thread = await daemon.thread(undefined, { cwd: repo })
  const staged = await read(daemon, thread.id, 'staged')
  expect(staged).toMatchObject({ repo: true, base: 'staged', bases: [{ base: 'uncommitted' }, { base: 'staged' }], files: [{ path: 'first.md', change: 'added' }] })
  expect(staged.patches[0]!.patch).toContain('+first')
  const uncommitted = await read(daemon, thread.id)
  expect(uncommitted).toMatchObject({ repo: true, base: 'uncommitted' })
  expect(uncommitted.patches[0]!.patch).toContain('+second')
  await daemon.close()
})

it("lists how each file changed, without reading its patch: renamed, binary, generated; then a file's patch alone", async () => {
  const daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'kinds')
  await mkdir(join(repo, 'gen'), { recursive: true })
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, '.gitattributes'), 'gen/** linguist-generated\n')
  await writeFile(join(repo, 'old name.md'), Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n')
  await writeFile(join(repo, 'logo.png'), Buffer.from([0, 1, 2, 3]))
  await writeFile(join(repo, 'gen', 'api.ts'), 'export {}\n')
  await writeFile(join(repo, '[x]*.md'), 'stars\n')
  await writeFile(join(repo, 'gone.md'), 'gone\n')
  run('add', '.'); run('commit', '-qm', 'start')
  run('mv', 'old name.md', 'new name.md')
  await writeFile(join(repo, 'logo.png'), Buffer.from([0, 1, 2, 4]))
  await writeFile(join(repo, 'gen', 'api.ts'), 'export const a = 1\n')
  await writeFile(join(repo, '[x]*.md'), 'stars, changed\n')
  run('rm', '-q', 'gone.md')
  const thread = await daemon.thread(undefined, { cwd: repo })
  const got = await read(daemon, thread.id)
  expect(got.files).toEqual([
    { path: '[x]*.md', change: 'modified', additions: 1, deletions: 1 },
    { path: 'gen/api.ts', change: 'modified', additions: 1, deletions: 1, generated: true },
    { path: 'gone.md', change: 'removed', additions: 0, deletions: 1 },
    { path: 'logo.png', change: 'modified', additions: 0, deletions: 0, binary: true },
    { path: 'new name.md', previous: 'old name.md', change: 'renamed', additions: 0, deletions: 0 },
  ])
  // A name with a glob's characters is that file only; a binary file and a rename without changes have no patch.
  expect(got.patches).toEqual([
    { patch: '@@ -1 +1 @@\n-stars\n+stars, changed' },
    { patch: '@@ -1 +1 @@\n-export {}\n+export const a = 1' },
    { patch: '@@ -1 +0,0 @@\n-gone' },
    {},
    { previous: 'old name.md' },
  ])
  // A commit by its id only: never an option or a range.
  for (const ref of ['--output=/tmp/x', 'HEAD', 'main..HEAD']) {
    await expect(daemon.call(PATCHES, { thread: thread.id, base: 'uncommitted', ref, files: [{ path: 'gone.md' }] })).rejects.toThrow()
  }
  await daemon.close()
})

// At a tenth of the scale of huge.perf.ts's (`pnpm test:perf`), which sees it done in a moment: what's listed and read,
// and the daemon answering all along.
it('lists many changed files and reads a 20,000-line one, the daemon answering all along', { timeout: 60_000 }, () => listsHuge(200))

it('answers other calls while git lists slowly, and lists a folder one at a time: those asked meanwhile share the next', { timeout: 60_000 }, async () => {
  const daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'slow')
  await mkdir(repo)
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'a.md'), 'a\n')
  run('add', '.'); run('commit', '-qm', 'a')
  await writeFile(join(repo, 'a.md'), 'b\n')
  // A git whose listing takes a second and a half, as a huge folder's does from a cold disk; each listing logged.
  const bin = join(daemon.dataDir, 'bin')
  const log = join(daemon.dataDir, 'listings.log')
  await mkdir(bin)
  await writeFile(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" --raw "*) echo listed >> '${log}'; sleep 1.5;; esac\nexec '${execFileSync('which', ['git']).toString().trim()}' "$@"\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  try {
    const thread = await daemon.thread(undefined, { cwd: repo })
    let slowest = 0
    let pings = 0
    let pinging = true
    const pinger = (async () => {
      while (pinging) {
        const at = performance.now()
        await daemon.call('thread.list')
        slowest = Math.max(slowest, performance.now() - at)
        pings++
        await new Promise((done) => setTimeout(done, 20))
      }
    })()
    const list = () => daemon.call<Changes>(DIFF, { thread: thread.id })
    const first = list()
    await new Promise((done) => setTimeout(done, 500))
    // Asked while the first runs: both wait for it, then share one listing.
    const [a, b, c] = await Promise.all([first, list(), list()])
    pinging = false
    await pinger
    expect(a).toMatchObject({ repo: true, files: [{ path: 'a.md', change: 'modified' }] })
    expect(b).toEqual(a)
    expect(c).toEqual(a)
    expect((await readFile(log, 'utf8')).trim().split('\n')).toHaveLength(2)
    // The daemon answered all along, its slowest answer under 100 ms.
    expect(pings).toBeGreaterThan(50)
    expect(slowest).toBeLessThan(100)
  } finally {
    process.env.PATH = path
    await daemon.close()
  }
})

type Result = { role?: string; toolCallId?: string; isError?: boolean; content?: { text?: string }[] }
/** A thread's tool result for the call `id`. */
const result = async (daemon: TestDaemon, thread: string, id: string) => (JSON.parse(await daemon.transcript(thread)) as { model?: Result[] }[])
  .map((entry) => entry.model?.[0]).find((message) => message?.role === 'toolResult' && message.toolCallId === id)!
const panes = async (daemon: TestDaemon, thread: string) => ((await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread)!.panes ?? []) as Pane[]

it('tells the agent it can open Changes and opens it, unless the machine has git off', async () => {
  const open = (id: string) => callTool('pane_open', { kind: 'diff' }, id)
  const daemon = await testDaemon({ extensions: [git], model: [open('on'), say('There.'), open('off'), say('There.')] })
  const on = await daemon.thread('show me')
  expect(await daemon.transcript(on.id)).toContain('\\"diff\\": the changes in the working folder')
  expect((await result(daemon, on.id, 'on')).isError).toBeFalsy()
  expect((await panes(daemon, on.id)).map((p) => p.kind)).toEqual(['diff'])

  await daemon.call('settings.set', { key: 'extensions.git', value: false })
  const off = await daemon.thread('show me')
  expect(await daemon.transcript(off.id)).not.toContain('\\"diff\\": the changes')
  // Refused, naming the kinds there are.
  const refused = await result(daemon, off.id, 'off')
  expect(refused.isError).toBe(true)
  expect(refused.content?.[0]?.text).toContain('no "diff" pane')
  expect(refused.content?.[0]?.text).toContain('"editor"')
  expect(await panes(daemon, off.id)).toEqual([])
  await daemon.close()
})
