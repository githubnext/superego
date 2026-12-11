// A folder of many changed files and a 20,000-line one, each of whose lines changed: listed, and a file's patch read, as
// the pane does, the daemon answering all along. daemon.test.ts at a small scale; huge.perf.ts at the scale of a large
// change (`pnpm test:perf`), which takes a minute and more on a busy Mac, whose file scanning looks at each file git
// reads.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from 'vitest'
import { testDaemon } from '@superegotools/sdk/testing'
import git from '../src/daemon.ts'
import { DIFF, PATCHES, type Changes, type Patches } from '../src/shared.ts'

/** A thread's changes in a folder of `count` small files changed and a 20,000-line one, read as the pane reads them. */
export async function listsHuge(count: number) {
  const daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'huge')
  const { files, ms } = await hugeRepo(repo, count)
  const thread = await daemon.thread(undefined, { cwd: repo })
  // The daemon asked something else every 20 ms throughout: its slowest answer.
  let slowest = 0
  let pinging = true
  const pings = (async () => {
    while (pinging) {
      const at = performance.now()
      await daemon.call('thread.list')
      slowest = Math.max(slowest, performance.now() - at)
      await new Promise((done) => setTimeout(done, 20))
    }
  })()
  const listedAt = performance.now()
  const got = await daemon.call<Changes>(DIFF, { thread: thread.id })
  const listMs = performance.now() - listedAt
  if (!got.repo) throw new Error('not a repository')
  expect(got.files).toHaveLength(files + 1)
  expect(got.files.find((f) => f.path === 'src/huge.ts')).toMatchObject({ additions: 20_000, deletions: 20_000 })
  const readAt = performance.now()
  const { patches } = await daemon.call<Patches>(PATCHES, { thread: thread.id, base: got.base, ref: got.ref, files: [{ path: 'src/huge.ts' }] })
  const hugeMs = performance.now() - readAt
  expect(patches[0]!.patch!.split('\n').length).toBeGreaterThan(40_000)
  // The first screen's files: 8 at a time, as the pane asks.
  const screenAt = performance.now()
  await daemon.call<Patches>(PATCHES, { thread: thread.id, base: got.base, ref: got.ref, files: got.files.slice(0, 8).map((f) => ({ path: f.path })) })
  const screenMs = performance.now() - screenAt
  pinging = false
  await pings
  const json = JSON.stringify(got).length
  console.log(`git: ${count.toLocaleString('en')} changed files and a 20,000-line one:`, JSON.stringify({ setupMs: Math.round(ms), listMs: Math.round(listMs), listBytes: json, hugePatchMs: Math.round(hugeMs), firstScreenPatchesMs: Math.round(screenMs), slowestOtherAnswerMs: Math.round(slowest) }))
  // How long git takes to list them turns on the machine (its disk, what else runs); the daemon's answers don't wait on it.
  expect(hugeMs).toBeLessThan(5_000)
  expect(slowest).toBeLessThan(1_000)
  await daemon.close()
}

/**
 * A repository with `files` small files changed and a 20,000-line file each of whose lines changed, uncommitted. Its
 * commit is made by `git fast-import`, in one pack, and the files written once, changed: as many files written and git
 * objects made one by one took a minute on a Mac whose file scanning looks at each.
 */
async function hugeRepo(repo: string, files: number) {
  const at = performance.now()
  await mkdir(join(repo, 'src'), { recursive: true })
  const run = (args: string[], input?: string) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024, ...(input === undefined ? {} : { input }) })
  run(['init', '-q', '-b', 'main'])
  const contents = (round: number) => [
    ...Array.from({ length: files }, (_, i) => [join('src', `f${String(i).padStart(5, '0')}.ts`), `export const f${i} = ${round}\n`] as const),
    [join('src', 'huge.ts'), Array.from({ length: 20_000 }, (_, i) => `export const value${i} = ${round ? `'${i}'` : i}`).join('\n') + '\n'] as const,
  ]
  const commit = ['commit refs/heads/main\ncommitter t <t@t> 0 +0000\ndata 5\nstart\n']
  for (const [path, text] of contents(0)) commit.push(`M 100644 inline ${path}\ndata ${Buffer.byteLength(text)}\n${text}\n`)
  run(['fast-import', '--quiet'], commit.join(''))
  run(['read-tree', 'HEAD'])
  await Promise.all(contents(1).map(([path, text]) => writeFile(join(repo, path), text)))
  return { files, ms: performance.now() - at }
}
