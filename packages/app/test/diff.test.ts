// The kit's diffs, without drawing them: a unified diff split into its files, each with how it changed, its counts and
// its hunks; what a changed file is (the change itself, a test, a lockfile, generated) and a change's size by its core
// files; which files are folded until asked for; and a list's patches fetched only for the files shown, kept by path as
// the list is given again.
import { expect, it, vi } from 'vitest'
import { coreFirst, describeSize, diffKind, DiffFiles, diffSize, folded, foldedApart, secondary, splitDiff, type DiffEntry, type DiffPatch } from '../src/renderer/diffs/files.ts'
import { parseDiff } from '../src/renderer/diffs/view.tsx'

const diff = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -3,3 +3,4 @@ start',
  ' kept',
  '-gone',
  '+new',
  '+also new',
  ' kept too',
  'diff --git a/docs/new.md b/docs/new.md',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/docs/new.md',
  '@@ -0,0 +1 @@',
  '+hello',
  '\\ No newline at end of file',
  'diff --git a/old.ts b/now.ts',
  'similarity index 100%',
  'rename from old.ts',
  'rename to now.ts',
  'diff --git a/logo.png b/logo.png',
  'deleted file mode 100644',
  'Binary files a/logo.png and /dev/null differ',
  '',
].join('\n')

it('splits a unified diff into its files: how each changed, what it adds and removes, and its hunks without the head', () => {
  const { files, patches } = splitDiff(diff)
  expect(files).toEqual([
    { path: 'src/app.ts', change: 'modified', additions: 2, deletions: 1 },
    { path: 'docs/new.md', change: 'added', additions: 1, deletions: 0 },
    { path: 'now.ts', previous: 'old.ts', change: 'renamed', additions: 0, deletions: 0 },
    { path: 'logo.png', change: 'removed', additions: 0, deletions: 0 },
  ])
  expect(patches[0]!.patch!.split('\n')[0]).toBe('@@ -3,3 +3,4 @@ start')
  expect(patches[1]).toEqual({ patch: '@@ -0,0 +1 @@\n+hello\n\\ No newline at end of file' })
  expect(patches[2]).toEqual({ previous: 'old.ts' })
  expect(patches[3]).toEqual({})
  expect(splitDiff('')).toEqual({ files: [], patches: [] })
  expect(parseDiff(diff).map(({ path, added, removed }) => ({ path, added, removed }))[0]).toEqual({ path: 'src/app.ts', added: 2, removed: 1 })
  expect(parseDiff(diff)[1]!.lines).toEqual(['@@ -0,0 +1 @@', '+hello', '\\ No newline at end of file'])
})

it("folds lockfiles, generated files and large diffs until they're asked for, but not tests; apart, tests too", () => {
  const f = (path: string, lines = 10, generated = false) => folded({ path, additions: lines, deletions: 0, generated })
  expect(f('pnpm-lock.yaml')).toBe('lockfile')
  expect(f('web/package-lock.json')).toBe('lockfile')
  expect(f('Gemfile.lock')).toBe('lockfile')
  expect(f('flake.lock')).toBe('lockfile')
  expect(f('go.sum')).toBe('lockfile')
  expect(f('src/schema.ts', 10, true)).toBe('generated')
  expect(f('public/app.min.js')).toBe('generated')
  expect(f('dist/app.js.map')).toBe('generated')
  expect(f('src/app.test.ts')).toBeUndefined()
  expect(f('src/app.test.ts', 900)).toBe('large')
  expect(f('src/huge.ts', 900)).toBe('large')
  expect(f('src/app.ts', 800)).toBeUndefined()
  expect(f('src/lock.ts')).toBeUndefined()
  expect(f('docs/sitemap.xml')).toBeUndefined()
  // Where what comes with a change is drawn apart (Changes, the kit's Diff), a test is folded too.
  expect(foldedApart({ path: 'src/app.test.ts', additions: 1, deletions: 0 })).toBe('test')
  expect(foldedApart({ path: 'yarn.lock', additions: 1, deletions: 0 })).toBe('lockfile')
  expect(foldedApart({ path: 'src/app.ts', additions: 1, deletions: 0 })).toBeUndefined()
  const apart = new DiffFiles(async () => undefined, { fold: foldedApart })
  apart.set([{ path: 'src/a.ts', change: 'modified', additions: 1, deletions: 0 }, { path: 'src/a.test.ts', change: 'modified', additions: 1, deletions: 0 }], 'apart')
  expect([apart.open(0), apart.why(1), apart.open(1)]).toEqual([true, 'test', false])
})

it('tells the change itself from the tests, lockfiles and generated files that come with it, by path', () => {
  const lockfiles = ['pnpm-lock.yaml', 'web/package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb', 'Cargo.lock', 'Gemfile.lock', 'poetry.lock', 'go.sum', 'flake.lock']
  for (const p of lockfiles) expect([p, diffKind(p)]).toEqual([p, 'lockfile'])
  for (const p of ['public/app.min.js', 'vendor/x.min.css', 'dist/index.js', 'packages/a/dist/b.d.ts', 'src/api.generated.ts', 'test/__snapshots__/x.ts.snap', 'out/app.js.map', 'app-bundle.js']) {
    expect([p, diffKind(p)]).toEqual([p, 'generated'])
  }
  for (const p of ['src/app.test.ts', 'src/app.spec.tsx', 'src/__tests__/app.ts', 'test/helpers.ts', 'packages/cli/tests/run.ts', 'pkg/x_test.go', 'tests_py/test_parse.py', 'lib/parse_test.py', 'app/models/user_spec.rb']) {
    expect([p, diffKind(p)]).toEqual([p, 'test'])
  }
  for (const p of ['src/app.ts', 'src/lock.ts', 'src/testing.ts', 'src/contest/x.ts', 'docs/spec.md', 'distill/x.ts', 'src/minimal.ts', 'README.md', 'src/test-utils.ts']) {
    expect([p, diffKind(p)]).toEqual([p, 'core'])
  }
  // Marked generated otherwise (a .gitattributes), whatever its name; a lockfile is one still.
  expect(diffKind('src/schema.ts', true)).toBe('generated')
  expect(diffKind('pnpm-lock.yaml', true)).toBe('lockfile')
})

it('lists source before docs and config, then tests, lockfiles and generated files, each in its own order', () => {
  const order = (...paths: string[]) => coreFirst(paths.map((path) => ({ path }))).map((f) => f.path)
  expect(order('CHANGELOG.md', 'dist/a.js', 'package.json', 'src/b.test.ts', 'src/b.ts', 'yarn.lock', 'src/a.test.ts', 'src/a.ts', 'README.md')).toEqual([
    'src/b.ts', 'src/a.ts', 'CHANGELOG.md', 'package.json', 'README.md', 'src/b.test.ts', 'src/a.test.ts', 'yarn.lock', 'dist/a.js',
  ])
  for (const p of ['docs/spec.md', '.github/workflows/ci.yml', 'pyproject.toml', 'tsconfig.json', 'vite.config.ts', '.gitignore', '.env.local', '.eslintrc.cjs', 'LICENSE', 'Dockerfile.site']) {
    expect(order(p, 'src/a.ts')).toEqual(['src/a.ts', p])
    // Still the change itself: counted in its size, and shown.
    expect([p, diffKind(p), foldedApart({ path: p, additions: 1, deletions: 0 })]).toEqual([p, 'core', undefined])
  }
  // Source all the same, whatever its folder or name says.
  for (const p of ['src/docs/page.tsx', 'docs/theme.css', '.github/scripts/release.ts', 'src/changelog.tsx', 'src/config.ts', 'src/env.ts']) {
    expect(order(p, 'src/a.ts')).toEqual([p, 'src/a.ts'])
  }
  // Marked generated (a .gitattributes), a doc goes with the generated files.
  expect(coreFirst([{ path: 'docs/api.md', generated: true }, { path: 'src/a.test.ts' }, { path: 'README.md' }]).map((f) => f.path)).toEqual(['README.md', 'src/a.test.ts', 'docs/api.md'])
})

it("sizes a change by its core files, the rest counted apart and said in words", () => {
  const size = diffSize([
    { path: 'src/fix.ts', additions: 80, deletions: 19 },
    { path: 'src/other.ts', additions: 4, deletions: 0 },
    ...[1, 2, 3, 4].map((n) => ({ path: `src/a${n}.test.ts`, additions: n === 1 ? 607 : 1, deletions: n === 1 ? 39 : 1 })),
    { path: 'pnpm-lock.yaml', additions: 1240, deletions: 310 },
  ])
  expect(size.core).toEqual({ files: 2, additions: 84, deletions: 19 })
  expect(size.test).toEqual({ files: 4, additions: 610, deletions: 42 })
  expect(size.lockfile).toEqual({ files: 1, additions: 1240, deletions: 310 })
  expect(size.generated).toEqual({ files: 0, additions: 0, deletions: 0 })
  expect(secondary(size)).toEqual({ files: 5, additions: 1850, deletions: 352 })
  expect(describeSize(size)).toBe('Core changes: +84 −19 · Excluded: 4 test files (+610 −42), 1 lockfile (+1,240 −310)')
  // Nothing apart: its +N −N says it all.
  expect(describeSize(diffSize([{ path: 'src/fix.ts', additions: 1, deletions: 1 }]))).toBeUndefined()
  // Nothing but tests and generated files: said so, not "Core changes: +0 −0".
  expect(describeSize(diffSize([{ path: 'test/a.ts', additions: 3, deletions: 0 }, { path: 'dist/a.js', additions: 1, deletions: 1 }, { path: 'dist/b.js', additions: 1, deletions: 0 }])))
    .toBe('No core changes, only 1 test file (+3 −0), 2 generated files (+2 −1)')
})

const entry = (path: string, more: Partial<DiffEntry> = {}): DiffEntry => ({ path, change: 'modified', additions: 1, deletions: 1, ...more })

it("fetches the patches of only the files seen and shown, a chunk at a time once scrolling rests; one asked for at once", async () => {
  vi.useFakeTimers()
  try {
    const asked: [number, string[], boolean][] = []
    const files = new DiffFiles(async (from, chunk, byUser) => {
      asked.push([from, chunk.map((f) => f.path), byUser])
      return chunk.map((f): DiffPatch => ({ patch: `@@ -1 +1 @@\n-${f.path}\n+${f.path}!` }))
    }, { chunk: 2 })
    files.set([entry('a'), entry('b'), entry('pnpm-lock.yaml'), entry('d'), entry('e')], 'one')
    expect(files.open(2)).toBe(false)
    files.seen('a', true)
    files.seen('b', true)
    files.seen('pnpm-lock.yaml', true)
    expect(asked).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    expect(asked).toEqual([[0, ['a', 'b'], false]])
    expect(files.state(0).patch?.patch).toContain('+a!')
    // The lockfile, folded, wasn't fetched; asked for, its chunk is at once.
    files.toggle(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.at(-1)).toEqual([2, ['pnpm-lock.yaml', 'd'], true])
    expect(files.state(2).patch?.patch).toContain('pnpm-lock.yaml!')

    // Given again (the same changes looked at afresh): each file keeps its patch and whether it's shown, by its path;
    // the patches of those on screen fetched again, the rest once they're seen.
    const before = files.state(0).patch
    files.set([entry('new'), entry('a'), entry('b'), entry('pnpm-lock.yaml')], 'two')
    expect(files.indexOf('a')).toBe(1)
    expect(files.state(1)).toMatchObject({ patch: before, stale: true })
    expect(files.open(3)).toBe(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(asked.slice(2).map(([from, chunk]) => [from, chunk])).toEqual([[0, ['new', 'a']], [2, ['b', 'pnpm-lock.yaml']]])
    // The same patch kept as it was, so it isn't drawn again.
    expect(files.state(1)).toMatchObject({ stale: false })
    expect(files.state(1).patch).toBe(before)
  } finally {
    vi.useRealTimers()
  }
})

it("counts a file the list didn't by its patch, folding it then if it's large", async () => {
  const added: Record<string, DiffPatch> = { 'a.ts': { patch: '@@ -0,0 +1,2 @@\n+a\n+b', additions: 2 }, 'big.ts': { patch: '@@ -0,0 +1,900 @@', additions: 900 }, 'logo.png': { note: 'Binary file' } }
  const files = new DiffFiles(async (_from, chunk) => chunk.map((f) => added[f.path]))
  files.set([...Object.keys(added).map((path) => entry(path, { change: 'added', additions: 0, deletions: 0, uncounted: true })), entry('c.ts')], 'new')
  expect([0, 1, 2, 3].map((i) => files.counts(i)?.additions)).toEqual([undefined, undefined, undefined, 1])
  expect(files.open(1)).toBe(true)
  files.retry(0)
  await vi.waitFor(() => expect(files.state(0).patch).toBeDefined())
  expect([0, 1, 2].map((i) => files.counts(i))).toEqual([{ additions: 2, deletions: 0 }, { additions: 900, deletions: 0 }, undefined])
  expect([0, 1, 2].map((i) => files.why(i))).toEqual([undefined, 'large', undefined])
})

it('reads again, once on screen, a folded file whose count came from its patch; the count it had, and folded, until then', async () => {
  vi.useFakeTimers()
  try {
    const lines: Record<string, number> = { 'log.txt': 900, 'notes.txt': 3 }
    let asked = 0
    const files = new DiffFiles(async (_from, chunk) => { asked++; return chunk.map((f): DiffPatch => ({ patch: `@@ -0,0 +1,${lines[f.path]} @@`, additions: lines[f.path]! })) }, { chunk: 1 })
    const look = () => files.set([...Object.keys(lines).map((path) => entry(path, { change: 'added', additions: 0, deletions: 0, uncounted: true })), entry('big.ts', { additions: 900 })], 'new')
    const added = () => [0, 1].map((i) => files.counts(i)?.additions)
    look()
    for (const f of files.files) files.seen(f.path, true)
    await vi.advanceTimersByTimeAsync(200)
    expect(added()).toEqual([900, 3])
    files.toggle(1, false)
    expect([0, 1, 2].map((i) => files.open(i))).toEqual([false, false, false])
    // Large, folded by itself; and one the user folded. The one the list counted has nothing to read while folded.
    expect(asked).toBe(2)
    Object.assign(lines, { 'log.txt': 10, 'notes.txt': 4 })
    look()
    expect(added()).toEqual([900, 3])
    await vi.advanceTimersByTimeAsync(200)
    expect(added()).toEqual([10, 4])
    expect([files.why(0), files.open(0), files.open(1)]).toEqual([undefined, true, false])
    expect(asked).toBe(4)
    // Off screen, not until it's scrolled to; then once.
    files.seen('notes.txt', false)
    lines['notes.txt'] = 5
    look()
    await vi.advanceTimersByTimeAsync(200)
    expect([added(), asked]).toEqual([[10, 4], 5])
    files.seen('notes.txt', true)
    await vi.advanceTimersByTimeAsync(200)
    expect([added(), asked]).toEqual([[10, 5], 6])
  } finally {
    vi.useRealTimers()
  }
})

it('fetches for a list given again while the one before still fetches: as soon as that one ends', async () => {
  vi.useFakeTimers()
  try {
    const answers: (() => void)[] = []
    const files = new DiffFiles(async (_from, chunk) => { await new Promise<void>((done) => answers.push(done)); return chunk.map((f) => ({ patch: f.path })) }, { atOnce: 1 })
    files.set([entry('a')], 'one')
    files.seen('a', true)
    await vi.advanceTimersByTimeAsync(200)
    files.set([entry('a')], 'two')
    await vi.advanceTimersByTimeAsync(200)
    expect(answers).toHaveLength(1)
    answers[0]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toHaveLength(2)
    answers[1]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(files.state(0)).toMatchObject({ patch: { patch: 'a' }, loading: false })
  } finally {
    vi.useRealTimers()
  }
})

it('says what failed on the files it was for, to retry; drops what comes for a list given again since', async () => {
  let fail = true
  let release: () => void = () => {}
  const files = new DiffFiles(async (_from, chunk) => {
    if (fail) throw new Error('offline')
    await new Promise<void>((done) => { release = done })
    return chunk.map(() => ({ patch: '@@ -1 +1 @@\n-x\n+y' }))
  }, { chunk: 10 })
  files.set([entry('a')], 'one')
  files.toggle(0, true)
  await vi.waitFor(() => expect(files.state(0).error).toBe('offline'))
  fail = false
  files.retry(0)
  await vi.waitFor(() => expect(files.state(0).loading).toBe(true))
  files.set([entry('b')], 'two')
  release()
  await new Promise((done) => setTimeout(done, 10))
  expect(files.state(0)).toEqual({ version: 0 })
})

it("keys a file's diff by its list, path and patch: a refresh with the same patch reuses its highlighting, a change doesn't", async () => {
  const { diffOf } = await import('../src/renderer/diffs/list.tsx')
  const file: DiffEntry = { path: 'src/app.ts', change: 'modified', additions: 2, deletions: 1 }
  const patch: DiffPatch = { patch: '@@ -1,2 +1,3 @@\n kept\n-gone\n+new\n+also new' }
  const key = (p: DiffPatch, list = 'main') => diffOf(file, p, list)!.cacheKey
  expect(key(patch)).toBe(key({ ...patch }))
  expect(key(patch)).not.toBe(key({ patch: patch.patch!.replace('also new', 'also newer') }))
  expect(key(patch)).not.toBe(key(patch, 'other'))
  expect(key(patch)).toMatch(/^main:src\/app\.ts:/)
})
