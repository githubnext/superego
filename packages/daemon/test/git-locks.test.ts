// Superego's own git reads and an agent's git in the same checkout: a read refreshes the index only if it may, so it never
// holds `index.lock` as the agent adds or commits.
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { uncommitted } from '../../../profiles/lead/remote.ts'
import { gitIn } from '../../../extensions/git/src/run.ts'
import { git } from '../src/git.ts'

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/**
 * A checkout git takes its time over while it holds the index, where it may: `status` through its search for untracked
 * files (there are many), `diff` as it writes down that a file touched since is the same (its clean filter sleeps).
 */
function slow() {
  dir = mkdtempSync(join(tmpdir(), 'git-locks-'))
  const run = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
  run('init', '-q')
  run('config', 'filter.slow.clean', 'cat')
  writeFileSync(join(dir, '.gitattributes'), 'slow.txt filter=slow\n')
  writeFileSync(join(dir, 'slow.txt'), 'one\n')
  run('add', '.')
  run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'first')
  run('config', 'filter.slow.clean', 'sleep 0.2; cat')
  utimesSync(join(dir, 'slow.txt'), 1, 1)
  for (let i = 0; i < 4_000; i++) mkdirSync(join(dir, 'untracked', String(i)), { recursive: true })
  for (let i = 0; i < 4_000; i++) writeFileSync(join(dir, 'untracked', String(i), 'file'), '')
}

it.each([
  ['the daemon’s status', () => git(dir, ['status', '--porcelain', '--untracked-files=all'])],
  ['the diff Changes shows', () => gitIn(dir)(['diff', '--stat'])],
  ['a diff from the last commit', () => gitIn(dir)(['diff', '--raw', 'HEAD'])],
  ['Lead’s look at a lane', () => uncommitted(dir)],
])('lets an agent’s git add through while %s is under way', async (_name, read) => {
  slow()
  // By itself: the index is as it was, though git would rather write down what it found of the touched file.
  const index = () => { const { ino, mtimeMs } = statSync(join(dir, '.git', 'index')); return [ino, mtimeMs] }
  const before = index()
  await read()
  expect(index()).toEqual(before)

  let over = false
  const reading = read().finally(() => { over = true })
  let adds = 0
  while (!over) {
    writeFileSync(join(dir, `${adds}.txt`), 'new\n')
    await new Promise<void>((done, fail) => execFile('git', ['-C', dir, 'add', `${adds}.txt`], (error, _out, err) => error ? fail(new Error(err)) : done()))
    adds++
  }
  await reading
  // It was under way as they ran.
  expect(adds).toBeGreaterThan(3)
}, 20_000)

it('shows in Changes a file edited as its index was written, as long as before', async () => {
  dir = mkdtempSync(join(tmpdir(), 'git-locks-'))
  const run = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
  run('init', '-q')
  // All in one second, as git counts, and looked at in the next: only its content says it changed.
  const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) })
  await wait(1_000 - Date.now() % 1_000)
  writeFileSync(join(dir, 'a.md'), 'a\n')
  run('add', '.')
  writeFileSync(join(dir, 'a.md'), 'b\n')
  await wait(1_100)
  expect(await gitIn(dir)(['diff', '--name-only'])).toBe('a.md\n')
})
