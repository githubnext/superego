// The kit's diffs, without drawing them: a unified diff split into its files, each with how it changed, its counts and
// its hunks; which files are folded until asked for; and a list's patches fetched only for the files shown, kept by
// path as the list is given again.
import { expect, it, vi } from 'vitest'
import { DiffFiles, folded, splitDiff, type DiffEntry, type DiffPatch } from '../src/renderer/diffs/files.ts'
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

it("folds lockfiles, generated and minified files and large diffs until they're asked for", () => {
  const f = (path: string, lines = 10, generated = false) => folded({ path, additions: lines, deletions: 0, generated })
  expect(f('pnpm-lock.yaml')).toBe('lockfile')
  expect(f('web/package-lock.json')).toBe('lockfile')
  expect(f('Gemfile.lock')).toBe('lockfile')
  expect(f('flake.lock')).toBe('lockfile')
  expect(f('go.sum')).toBe('lockfile')
  expect(f('src/schema.ts', 10, true)).toBe('generated')
  expect(f('public/app.min.js')).toBe('minified')
  expect(f('dist/app.js.map')).toBe('minified')
  expect(f('src/huge.ts', 900)).toBe('large')
  expect(f('src/app.ts', 800)).toBeUndefined()
  expect(f('src/lock.ts')).toBeUndefined()
  expect(f('docs/sitemap.xml')).toBeUndefined()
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
