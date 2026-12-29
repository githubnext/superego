import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NOTE_ENTRY, type ThreadInfo } from '@superegotools/protocol'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { FOLLOW, INSPECT, PREVIEW, type Detail, type Item } from '../src/activity.ts'
import * as reads from '../src/activity-gh.ts'
import { advance, deliveryWindow } from '../src/activity-watch.ts'
import { githubExtension } from '../src/daemon.ts'
import { ATTACH, DETACH, type GithubFacts } from '../src/shared.ts'
import { fakeGh, prNode } from './fake-gh.ts'

const root = 'https://github.com/acme/app'
const pr: Item = { kind: 'pr', url: `${root}/pull/7`, id: 7, title: 'Untrusted', state: 'open', tone: 'quiet' }
const run: Item = { ...pr, kind: 'run', url: `${root}/actions/runs/8`, id: 8, state: 'failure', tone: 'fail', attempt: 1 }
const world = (state: string) => ({ login: 'octocat', prs: { 'acme/app#7': prNode('acme', 'app', 7, { state }) } })
let dir: string
let daemon: TestDaemon
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'github-activity-')) })
afterEach(async () => { await daemon?.close(); await rm(dir, { recursive: true, force: true }) })
const facts = async (thread: ThreadInfo) => (await daemon.facts(thread)).github as GithubFacts | undefined
const notes = async (thread: ThreadInfo) => {
  const { value } = await daemon.call<{ value: { entries: { kind: string; data?: Record<string, any>; model?: unknown }[] } }>('thread.watch', { thread: thread.id })
  return value.entries.filter(e => e.kind === NOTE_ENTRY && e.data?.by === 'github')
}
const intervals = { tick: 30, fast: 60, slow: 100 }

it('keeps a delivery watch through merge, omits archive and wakes only once without the title', async () => {
  const gh = await fakeGh(dir, world('OPEN'))
  let snapshot: Detail = { item: pr }
  let failure = false
  const inspect = async () => { if (failure) throw new Error('Offline'); return snapshot }
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals, activity: { ...reads, inspect } })],
    model: [callTool('bash', { command: `echo ${pr.url} # gh pr create` }), say('Opened.'), say('Noted.')] })
  const thread = await daemon.thread('Open a PR')
  const params = { thread: thread.id, url: pr.url, events: ['failure', 'ci'], wake: true }
  await daemon.until(async () => (await facts(thread))?.prs[0]?.state === 'open', 'attached')
  await daemon.dispatch(FOLLOW, { ...params, url: pr.url.replace('acme', 'Acme') })
  failure = true
  await daemon.until(async () => (await facts(thread))?.activity?.[0]?.error === 'Offline', 'error in facts')
  await gh.set(world('MERGED'))
  await daemon.until(async () => (await notes(thread)).some(n => n.data?.data.event === 'merged'), 'merge')
  expect((await notes(thread))[0]?.data?.actions).toEqual([expect.objectContaining({ label: 'Show' })])
  snapshot = { item: { ...pr, state: 'merged' }, mergeSha: 'abc', mergedAt: new Date().toISOString(), delivery: [run] }
  failure = false
  await daemon.until(async () => (await notes(thread)).some(n => n.data?.wake), 'wake')
  const checked = (await facts(thread))!.activity![0]!.checkedAt
  await daemon.until(async () => (await facts(thread))!.activity![0]!.checkedAt > checked, 'polled again')
  const wakes = (await notes(thread)).filter(n => n.data?.wake)
  expect(wakes).toHaveLength(1)
  expect(wakes[0]?.data?.actions[0].params).toMatchObject({ kind: 'pull-request', params: { url: pr.url } })
  expect(JSON.stringify(wakes[0]?.model)).toContain('Run #8 failed')
  expect(JSON.stringify(wakes[0]?.model)).not.toContain('Untrusted')
  await daemon.dispatch(DETACH, { thread: thread.id, pr: pr.url.replace('app', 'App') })
  expect(await facts(thread)).toBeUndefined()
  await expect(daemon.dispatch(FOLLOW, params)).rejects.toThrow(/Attach/)
})

it('follows issues without PRs, pauses on archive and detaches offline', async () => {
  const gh = await fakeGh(dir, world('OPEN'))
  const item: Item = { ...pr, kind: 'issue', url: `${root}/issues/7` }
  let snapshot: Detail = { item, comments: [] }
  const inspect = async () => snapshot
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals, activity: { ...reads, inspect } })] })
  const thread = await daemon.thread()
  const params = { thread: thread.id, url: item.url }
  await daemon.dispatch(FOLLOW, { ...params, events: ['comments'] })
  expect((await facts(thread))?.activity?.[0]).not.toHaveProperty('cursor')
  snapshot = { item, comments: [{ author: 'alice', at: '2026-01-01', body: 'hello' }] }
  await daemon.until(async () => (await notes(thread)).length === 1, 'comment')
  expect((await notes(thread))[0]?.data?.wake).toBeFalsy()
  await daemon.call('thread.archive', { thread: thread.id })
  const paused = await facts(thread)
  await new Promise(resolve => setTimeout(resolve, 250))
  expect(await facts(thread)).toEqual(paused)
  await daemon.dispatch(FOLLOW, { ...params, remove: true })
  expect(await facts(thread)).toBeUndefined()
})

it('refuses unknown hosts and shares the rate hold with PRs', async () => {
  const gh = await fakeGh(dir, { ...world('OPEN'), rateLimitedUntil: Math.ceil(Date.now() / 1000) + 30 })
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals })] })
  const thread = await daemon.thread()
  await expect(daemon.call(PREVIEW, { url: 'https://github.com.example.org/a/b/pull/1' })).rejects.toThrow(/signed in/)
  await expect(daemon.call(INSPECT, { url: 'https://example.org/a/b/issues/1' })).rejects.toThrow(/signed in/)
  await daemon.dispatch(ATTACH, { thread: thread.id, url: pr.url })
  await daemon.until(async () => (await facts(thread))?.prs[0]?.error?.kind === 'rate-limited', 'held')
  await expect(daemon.call(INSPECT, { url: run.url })).rejects.toThrow(/rate limit/)
})

it('baselines existing failures, counts new attempts and keeps the original deadline', () => {
  const detail = { mergedAt: new Date(1).toISOString(), item: { ...pr, state: 'merged' }, delivery: [run] }
  const events = ['failure', 'ci']
  const initial = advance(detail, events, false, undefined, 1)
  expect(initial.news).toEqual([])
  const next = advance({ ...detail, delivery: [{ ...run, attempt: 2 }] }, events, false, initial.follow, 100)
  expect(next.news).toHaveLength(1)
  expect(next.follow.cursor.until).toBe(1 + deliveryWindow)
})

it('keeps retained events through edits, retries a rejected notice and continues the sweep', async () => {
  const gh = await fakeGh(dir, world('OPEN'))
  const url = `${root}/issues/7`
  let changed = false
  let reject = true
  const inspect: typeof reads.inspect = async (_, target) => ({
    item: { ...pr, kind: 'issue', url: target, state: changed ? 'closed' : 'open' },
    comments: changed ? [{ author: 'alice', at: '2026-01-01', body: 'hello' }] : [],
  })
  const extension = githubExtension({ env: gh.env, intervals, activity: { ...reads, inspect } })
  daemon = await testDaemon({ extensions: [{ ...extension, setup(api) {
    return extension.setup!({ ...api, threads: { ...api.threads, notice: async (thread, note) => {
      if (reject && note.text.includes('comment')) throw new Error('Cannot notify')
      return api.threads.notice(thread, note)
    } } })
  } }] })
  const thread = await daemon.thread()
  const params = { thread: thread.id, url }
  await daemon.dispatch(FOLLOW, { ...params, events: ['comments'], wake: true })
  changed = true
  await daemon.dispatch(FOLLOW, { ...params, url: url.replace('acme', 'Acme'), events: ['comments', 'state'], wake: false })
  expect((await facts(thread))?.activity).toHaveLength(1)
  changed = false
  await daemon.dispatch(FOLLOW, { ...params, url: `${root}/issues/8`, events: ['state'] })
  changed = true
  await daemon.until(async () => (await facts(thread))?.activity?.[0]?.error === 'Cannot notify' && (await notes(thread)).length === 1, 'other watch notified')
  changed = false
  reject = false
  await daemon.until(async () => (await notes(thread)).some(n => n.data?.data.headline === 'New comment on issue #7'), 'retry without comment in snapshot')
  expect((await notes(thread)).find(n => n.data?.data.headline.includes('comment'))?.data?.wake).toBeFalsy()
  await daemon.dispatch(FOLLOW, { ...params, remove: true })
  expect((await facts(thread))?.activity).toHaveLength(1)
})

it('expires from merge even when the first merged snapshot arrives late', async () => {
  const gh = await fakeGh(dir, world('OPEN'))
  let snapshot: Detail = { item: pr }
  daemon = await testDaemon({ extensions: [githubExtension({ env: gh.env, intervals, activity: { ...reads, inspect: async () => snapshot } })] })
  const thread = await daemon.thread()
  const params = { thread: thread.id, url: pr.url, events: ['ci'] }
  await daemon.dispatch(ATTACH, { thread: thread.id, url: pr.url })
  await daemon.dispatch(FOLLOW, params)
  snapshot = { item: { ...pr, state: 'merged' }, mergedAt: new Date(Date.now() - deliveryWindow).toISOString(), delivery: [run] }
  await daemon.until(async () => !(await facts(thread))?.activity, 'expired')
  expect(await notes(thread)).toHaveLength(0)
  await expect(daemon.dispatch(FOLLOW, params)).rejects.toThrow(/24 hours/)
  const restored = JSON.parse(JSON.stringify(advance({ item: pr }, ['ci'], false).follow))
  restored.cursor.until = Date.now() + deliveryWindow
  expect(advance(snapshot, ['ci'], false, restored).news).toEqual([])
})
