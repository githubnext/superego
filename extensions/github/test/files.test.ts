// github's files changed, daemon half, against a real daemon and a fake gh: the list a page at a time with what the
// repository's .gitattributes marks generated, patches only of the files asked for (a page of GitHub's files API at a
// time, kept), a pull request pushed to meanwhile, the host's rate limit and failures, and none of it by the poller. Then
// a pull request of 10,000 files and 100,000 lines: listed as GitHub does (its first 3,000), the daemon still answering.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { IntentCache } from '@superegotools/daemon'
import type { IntentsAnswer } from '@superegotools/protocol'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { githubExtension } from '../src/daemon.ts'
import { ATTACH, FILES, FILES_CAP, INTENTS, FILES_PAGE, PATCH_CHUNK, PATCHES, PR, REFRESH, type FilesPage, type PatchesAnswer, type PrView } from '../src/shared.ts'
import { fakeGh, prNode, type FakeFile, type FakeGitHub } from './fake-gh.ts'

const URL = 'https://github.com/acme/app/pull/7'
const HEAD = 'a1f3c9e0000000000000000000000000000000ff'
const PUSHED = 'b2f3c9e0000000000000000000000000000000ee'
const FAST = { tick: 50, fast: 100, slow: 100, settle: 50, backoff: 400, maxBackoff: 400, recheck: 200 }

let dir: string
let daemon: TestDaemon | undefined
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-github-files-')) })
afterEach(async () => { await daemon?.close(); daemon = undefined; await rm(dir, { recursive: true, force: true }) })

const file = (path: string, more: Partial<FakeFile> = {}): FakeFile => ({ path, additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n a\n-b\n+B\n+c', ...more })
const world = (files: FakeFile[], more: Partial<FakeGitHub> = {}, head = HEAD): FakeGitHub => ({
  login: 'octocat', prs: { 'acme/app#7': prNode('acme', 'app', 7) }, files: { 'acme/app#7': { head, files } },
  attributes: { 'acme/app': '# ours\nsrc/generated/** linguist-generated\nsrc/generated/keep.ts -linguist-generated\n*.pb.go linguist-generated=true\n' }, ...more,
})
const filesCalls = async (gh: Awaited<ReturnType<typeof fakeGh>>) => (await gh.calls()).filter((c) => c.args.some((a) => a.includes('files(first:') || a.includes('/files?')))

it("lists a pull request's files a page at a time, and fetches patches only of the files asked for", async () => {
  const many = Array.from({ length: 150 }, (_, i) => file(`src/f${String(i).padStart(3, '0')}.ts`))
  const files = [file('src/generated/api.ts'), file('src/generated/keep.ts'), file('proto/x.pb.go'), file('assets/logo.png', { patch: undefined, status: 'added' }), ...many]
  const gh = await fakeGh(dir, world(files))
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals: FAST })] })
  const thread = await daemon.thread()
  await daemon.dispatch(ATTACH, { thread: thread.id, url: URL })
  await daemon.until(async () => Boolean((await daemon!.call<PrView>(PR, { url: URL })).pr.head), 'polled', 10_000)
  // The poller never asks for files.
  expect(await filesCalls(gh)).toEqual([])

  const first = await daemon.call<FilesPage>(FILES, { url: URL })
  expect(first).toMatchObject({ head: HEAD, total: 154, additions: 308, deletions: 154, page: 0, more: true })
  expect(first.files).toHaveLength(FILES_PAGE)
  expect(first.files.slice(0, 4).map((f) => [f.path, f.generated ?? false])).toEqual([
    ['src/generated/api.ts', true], ['src/generated/keep.ts', false], ['proto/x.pb.go', true], ['assets/logo.png', false],
  ])
  expect(first.files[0]).toMatchObject({ additions: 2, deletions: 1, change: 'modified', url: expect.stringMatching(/^https:\/\/github\.com\/acme\/app\/pull\/7\/files#diff-[0-9a-f]{64}$/) })
  const second = await daemon.call<FilesPage>(FILES, { url: URL, page: 1, head: HEAD })
  expect(second).toMatchObject({ head: HEAD, page: 1, more: false })
  expect(second.files.at(-1)!.path).toBe('src/f149.ts')
  // No patch fetched yet.
  expect((await gh.calls()).filter((c) => c.args.some((a) => a.includes('/files?')))).toEqual([])

  // The patches of the files from 0 on: a page of GitHub's files API, once however often asked.
  const patches = await daemon.call<PatchesAnswer>(PATCHES, { url: URL, head: HEAD, chunk: 0 })
  expect(patches.files).toHaveLength(PATCH_CHUNK)
  expect(patches.files[0]).toEqual({ path: 'src/generated/api.ts', patch: '@@ -1,2 +1,3 @@\n a\n-b\n+B\n+c' })
  expect(patches.files[3]).toEqual({ path: 'assets/logo.png' })
  await daemon.call<PatchesAnswer>(PATCHES, { url: URL, head: HEAD, chunk: 0 })
  const fetched = (await gh.calls()).filter((c) => c.args.some((a) => a.includes('/files?')))
  expect(fetched.map((c) => c.args.at(-1))).toEqual([`repos/acme/app/pulls/7/files?per_page=${PATCH_CHUNK}&page=1`])

  // Pushed to: the list's next page and the patches say so, and the first page is the new list.
  await gh.set(world([file('src/new.ts'), ...files], {}, PUSHED))
  expect(await daemon.call<PatchesAnswer>(PATCHES, { url: URL, head: HEAD, chunk: 3 })).toEqual({ files: [], moved: true })
  expect(await daemon.call<FilesPage>(FILES, { url: URL, page: 1, head: HEAD })).toMatchObject({ moved: true })
  // The first page is the list as it is now, whatever head the window knew.
  const now = await daemon.call<FilesPage>(FILES, { url: URL, head: HEAD })
  expect(now).toMatchObject({ head: PUSHED, total: 155 })
  expect(now.moved).toBeUndefined()
  expect(now.files[0]!.path).toBe('src/new.ts')
})

it("respects the host's rate limit and holds, and says what went wrong", async () => {
  const files = [file('a.ts'), file('b.ts')]
  const gh = await fakeGh(dir, world(files))
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals: FAST })] })
  await daemon.call<FilesPage>(FILES, { url: URL })

  // A listing that fails: said, and the host isn't held for it.
  await gh.set({ ...world(files), filesFailing: 'gh: Something went wrong (HTTP 502)' })
  await expect(daemon.call(FILES, { url: URL })).rejects.toThrow(/HTTP 502/)
  await gh.set({ ...world(files), patchesFailing: 'gh: Something went wrong (HTTP 500)' })
  await expect(daemon.call(PATCHES, { url: URL, head: HEAD, chunk: 0 })).rejects.toThrow(/HTTP 500/)

  // Rate-limited: held until it resets, for the poller too; not asked again meanwhile, even when the user asks.
  await gh.set({ ...world(files), rateLimitedUntil: Math.floor(Date.now() / 1000) + 3600 })
  await expect(daemon.call(PATCHES, { url: URL, head: HEAD, chunk: 0 })).rejects.toThrow(/rate limit/i)
  const before = (await gh.calls()).length
  await expect(daemon.call(PATCHES, { url: URL, head: HEAD, chunk: 0, asked: true })).rejects.toThrow(/rate limit on github\.com is used up until/)
  await expect(daemon.call(FILES, { url: URL, asked: true })).rejects.toThrow(/rate limit on github\.com is used up/)
  expect((await gh.calls()).length).toBe(before)

  // Little of it left, as an answer says: held until it resets.
  await daemon.close()
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals: FAST })] })
  await gh.set({ ...world(files), remaining: 10 })
  await daemon.call<FilesPage>(FILES, { url: URL })
  await expect(daemon.call(PATCHES, { url: URL, head: HEAD, chunk: 0 })).rejects.toThrow(/rate limit on github\.com is used up/)
})

it("doesn't ask a host gh isn't signed in to, nor without gh signed in", async () => {
  const gh = await fakeGh(dir, { ...world([file('a.ts')]), login: null })
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals: FAST })] })
  await expect(daemon.call(FILES, { url: URL })).rejects.toThrow(/gh auth login/)
  await gh.set(world([file('a.ts')]))
  await daemon.dispatch(REFRESH, {})
  await expect(daemon.call(FILES, { url: 'https://git.example.com/acme/app/pull/7' })).rejects.toThrow(/isn't signed in to git\.example\.com/)
  expect(await filesCalls(gh)).toEqual([])
})

// The fake gh takes a moment a call (a Node script); the daemon's own work is what's timed.
it('lists a pull request of 10,000 files and 100,000 lines as GitHub does, its first 3,000, and keeps answering', { timeout: 120_000 }, async () => {
  const gh = await fakeGh(dir, { login: 'octocat', prs: { 'acme/app#7': prNode('acme', 'app', 7) }, files: { 'acme/app#7': { head: HEAD, made: { count: 10_000, lines: 100_000 } } } })
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals: FAST })] })
  const started = performance.now()
  const first = await daemon.call<FilesPage>(FILES, { url: URL })
  const firstMs = performance.now() - started
  expect(first).toMatchObject({ total: 10_000, more: true })
  let pages = 1
  let page = first
  const listStarted = performance.now()
  while (page.more) { page = await daemon.call<FilesPage>(FILES, { url: URL, page: pages, head: HEAD }); pages++ }
  const listMs = performance.now() - listStarted
  expect(pages * FILES_PAGE).toBe(FILES_CAP)
  // The huge file's patch (20,000 lines) and the daemon still answering at once while it's fetched.
  const huge = daemon.call<PatchesAnswer>(PATCHES, { url: URL, head: HEAD, chunk: 0 })
  const pinged = performance.now()
  await daemon.call<PrView>(PR, { url: URL }).catch(() => undefined)
  const pingMs = performance.now() - pinged
  const { files } = await huge
  expect(files[3]!.patch!.split('\n')).toHaveLength(20_001)
  console.log(`10k-file PR: first page ${Math.round(firstMs)}ms, the other ${pages - 1} pages ${Math.round(listMs)}ms, a read while patches came ${Math.round(pingMs)}ms`)
})

it("lists no more files than GitHub gives the diffs of, and doesn't ask for those past them", async () => {
  // GitHub's GraphQL listing every file, its files API (the patches) stopping at FILES_CAP.
  const files = Array.from({ length: FILES_CAP + 150 }, (_, i) => file(`f${i}.ts`))
  const gh = await fakeGh(dir, { login: 'octocat', prs: { 'acme/app#7': prNode('acme', 'app', 7) }, files: { 'acme/app#7': { head: HEAD, files, listsAll: true } } })
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals: FAST })] })
  let page = await daemon.call<FilesPage>(FILES, { url: URL })
  expect(page.total).toBe(FILES_CAP + 150)
  let listed = page.files.length
  for (let at = 1; page.more; at++) { page = await daemon.call<FilesPage>(FILES, { url: URL, page: at, head: HEAD }); listed += page.files.length }
  expect(listed).toBe(FILES_CAP)
  const last = await daemon.call<PatchesAnswer>(PATCHES, { url: URL, head: HEAD, chunk: FILES_CAP / PATCH_CHUNK - 1 })
  expect(last.files.at(-1)!.path).toBe(`f${FILES_CAP - 1}.ts`)
  const before = (await filesCalls(gh)).length
  await expect(daemon.call(PATCHES, { url: URL, head: HEAD, chunk: FILES_CAP / PATCH_CHUNK })).rejects.toThrow(`first ${FILES_CAP} files only`)
  expect((await filesCalls(gh)).length).toBe(before)
})

it("groups a pull request's whole diff by intent: fetched as git writes it, a grouping kept for it answered without a model", async () => {
  const gh = await fakeGh(dir, world([file('src/app.ts'), file('test/app.test.ts')]))
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals: FAST })] })
  const thread = await daemon.thread()
  const diff = 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,3 @@\n a\n-b\n+B\n+c\ndiff --git a/test/app.test.ts b/test/app.test.ts\n--- a/test/app.test.ts\n+++ b/test/app.test.ts\n@@ -1,2 +1,3 @@\n a\n-b\n+B\n+c\n'
  const intents = [{ title: 'Capitalise B', why: 'It shouts now.', hunks: ['f0h0', 'f1h0'] }]
  // Where the daemon keeps github's groupings: its own folder's intents.
  const folder = join(daemon.dataDir, 'extensions', 'github', 'intents')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, `${IntentCache.key(`${thread.provider}/${thread.model}`, diff)}.json`), JSON.stringify({ intents, model: 'anthropic/claude-haiku', at: 1 }))
  expect(await daemon.call<IntentsAnswer>(INTENTS, { url: URL, thread: thread.id })).toEqual({ state: 'grouped', diff, intents, model: 'anthropic/claude-haiku', cached: true })
  expect((await gh.calls()).filter((c) => c.args.includes('Accept: application/vnd.github.diff'))).toHaveLength(1)
  // Pushed to: another diff, nothing kept, and no model asked until the user says to group (the test's scripted model
  // then refusing a side call).
  await gh.set(world([file('src/app.ts')]))
  expect(await daemon.call<IntentsAnswer>(INTENTS, { url: URL, thread: thread.id })).toMatchObject({ state: 'ungrouped' })
  await expect(daemon.call(INTENTS, { url: URL, thread: thread.id, group: true })).rejects.toMatchObject({ kind: 'scripted' })
  await expect(daemon.call(INTENTS, { url: 'https://example.com/nope' })).rejects.toThrow("Not a pull request's URL")
})
