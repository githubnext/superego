// A unified diff as both halves read it: its files, each file's hunks with the ids a grouping by intent names them by
// (`f<file>h<hunk>`), the same however often it's read.
import { expect, it } from 'vitest'
import { hunksOf, hunksOfDiff, parseDiff } from '../src/diff.ts'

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
].join('\n')

it('reads a unified diff into files, each with what it adds and removes, without the headers', () => {
  expect(parseDiff(diff)).toEqual([
    { path: 'src/app.ts', added: 2, removed: 1, lines: ['@@ -3,3 +3,4 @@ start', ' kept', '-gone', '+new', '+also new', ' kept too'] },
    { path: 'docs/new.md', added: 1, removed: 0, lines: ['@@ -0,0 +1 @@', '+hello'] },
  ])
  expect(parseDiff('')).toEqual([])
  // A renamed file is named as it is now.
  expect(parseDiff('diff --git a/old.ts b/now.ts\nsimilarity index 100%\nrename from old.ts\nrename to now.ts')[0]!.path).toBe('now.ts')
})

it('gives each hunk an id by its file and place, f<file>h<hunk>, with its lines from its @@ and its counts', () => {
  const two = parseDiff(diff.replace(' kept too', ' kept too\n@@ -20,2 +21,2 @@ later\n-old\n+new'))
  expect(hunksOfDiff(two).map(({ id, file, path, added, removed }) => ({ id, file, path, added, removed }))).toEqual([
    { id: 'f0h0', file: 0, path: 'src/app.ts', added: 2, removed: 1 },
    { id: 'f0h1', file: 0, path: 'src/app.ts', added: 1, removed: 1 },
    { id: 'f1h0', file: 1, path: 'docs/new.md', added: 1, removed: 0 },
  ])
  expect(hunksOf(two[0]!, 0)[1]!.lines).toEqual(['@@ -20,2 +21,2 @@ later', '-old', '+new'])
  // Read again, the same ids: both halves agree.
  expect(hunksOfDiff(parseDiff(diff)).map((h) => h.id)).toEqual(['f0h0', 'f1h0'])
})

it('makes a file without @@ (binary, a rename) one hunk of what it has', () => {
  const files = parseDiff('diff --git a/logo.png b/logo.png\nindex 1..2 100644\nBinary files a/logo.png and b/logo.png differ\ndiff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts')
  expect(hunksOfDiff(files).map(({ id, lines }) => ({ id, lines }))).toEqual([
    { id: 'f0h0', lines: ['Binary files a/logo.png and b/logo.png differ'] },
    { id: 'f1h0', lines: [] },
  ])
})
