// A diff grouped by intent: the bounded prompt the thread's model is shown, its answer held strictly to the diff's hunks,
// and groupings kept by diff and model, in memory and on disk.
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hunksOfDiff, parseDiff, RpcError } from '@superegotools/protocol'
import { checkIntents, HUNK_LINES, IntentCache, intentGrouper, intentModel, intentRequest, PROMPT_CHARS } from '../src/intents.ts'
import type { Completion, CompletionRequest } from '../src/complete.ts'

/** A file's diff of `hunks` hunks, each `lines` added lines long. */
const fileDiff = (path: string, hunks: number, lines = 2) => [
  `diff --git a/${path} b/${path}`, 'index 1..2 100644', `--- a/${path}`, `+++ b/${path}`,
  ...Array.from({ length: hunks }, (_, h) => [`@@ -${h * 100 + 1},1 +${h * 100 + 1},${lines + 1} @@`, ' kept', ...Array.from({ length: lines }, (_, i) => `+${path} ${h}.${i}`)]).flat(),
].join('\n')
const diff = [fileDiff('src/parse.ts', 2), fileDiff('src/view.tsx', 1), fileDiff('test/parse.test.ts', 1)].join('\n')
const hunks = hunksOfDiff(parseDiff(diff))

describe('the prompt', () => {
  it('shows each hunk under its id and path, with its counts', () => {
    const { prompt, hunks: asked } = intentRequest(diff)
    expect(asked.map((h) => h.id)).toEqual(['f0h0', 'f0h1', 'f1h0', 'f2h0'])
    expect(prompt).toContain('The change has 4 hunks.')
    expect(prompt).toContain('### f0h1 src/parse.ts (+2 −0)\n@@ -101,1 +101,3 @@\n kept\n+src/parse.ts 1.0')
    expect(prompt).toContain('### f2h0 test/parse.test.ts (+2 −0)')
  })

  it(`cuts a hunk to ${HUNK_LINES} lines, saying how many more`, () => {
    const { prompt } = intentRequest(fileDiff('big.ts', 1, 200))
    expect(prompt).toContain('+big.ts 0.117\n… 82 more lines')
    expect(prompt).not.toContain('+big.ts 0.118')
  })

  it(`stops showing hunks past ${PROMPT_CHARS} characters, listing the rest by file with their ids and counts`, () => {
    const many = Array.from({ length: 300 }, (_, i) => fileDiff(`src/file${i}.ts`, 2, 30)).join('\n')
    const { prompt, hunks: asked } = intentRequest(many)
    expect(asked).toHaveLength(600)
    expect(prompt.length).toBeLessThan(PROMPT_CHARS + 20_000)
    expect(prompt).toContain('These were too many to show; group them by their path:')
    expect(prompt).toContain('- src/file299.ts (+60 −0): f299h0, f299h1')
    expect(prompt).not.toContain('### f299h0')
    // Every hunk is in the prompt, shown or listed.
    for (const { id } of asked) expect(prompt).toContain(id)
  })
})

describe("the model's answer, held to the diff", () => {
  const answer = (groups: unknown) => JSON.stringify(groups)

  it('keeps groups that place every hunk once, their hunks in diff order', () => {
    const { intents, unknown, duplicate, missing } = checkIntents(answer([
      { title: 'Parse hunks', why: 'So they can be named.', hunks: ['f0h1', 'f0h0', 'f2h0'] },
      { title: 'Draw them', why: 'Shown by group.', hunks: ['f1h0'] },
    ]), hunks)
    expect(intents).toEqual([
      { title: 'Parse hunks', why: 'So they can be named.', hunks: ['f0h0', 'f0h1', 'f2h0'] },
      { title: 'Draw them', why: 'Shown by group.', hunks: ['f1h0'] },
    ])
    expect({ unknown, duplicate, missing }).toEqual({ unknown: [], duplicate: [], missing: [] })
  })

  it('drops ids it made up and ids named twice (the first group keeps one), and puts what it left out in Other changes', () => {
    const { intents, unknown, duplicate, missing } = checkIntents(answer([
      { title: 'Parse hunks', why: '', hunks: ['f0h0', 'f9h9', 'f0h0'] },
      { title: 'Draw them', why: 'Shown.', hunks: ['f0h0', 'f1h0', 3] },
      { title: 'Only made up', why: '', hunks: ['nope'] },
    ]), hunks)
    expect(unknown).toEqual(['f9h9', '3', 'nope'])
    expect(duplicate).toEqual(['f0h0', 'f0h0'])
    expect(missing).toEqual(['f0h1', 'f2h0'])
    expect(intents.map((g) => [g.title, g.hunks])).toEqual([
      ['Parse hunks', ['f0h0']], ['Draw them', ['f1h0']], ['Other changes', ['f0h1', 'f2h0']],
    ])
    // Every hunk exactly once.
    expect(intents.flatMap((g) => g.hunks).sort()).toEqual(hunks.map((h) => h.id).sort())
  })

  it("adds what's left out to its own Other changes, and an untitled group's hunks too", () => {
    const { intents } = checkIntents(answer([
      { title: 'Parse', why: '', hunks: ['f0h0'] },
      { title: '', why: '', hunks: ['f1h0'] },
      { title: 'Other changes', why: 'Odds and ends.', hunks: ['f2h0'] },
    ]), hunks)
    expect(intents.map((g) => [g.title, g.hunks])).toEqual([['Parse', ['f0h0']], ['Other changes', ['f0h1', 'f1h0', 'f2h0']]])
  })

  it('reads JSON fenced, with prose around it, or as { groups }; refuses an answer with none', () => {
    expect(checkIntents('```json\n[{"title":"All","why":"","hunks":["f0h0","f0h1","f1h0","f2h0"]}]\n```', hunks).intents).toHaveLength(1)
    expect(checkIntents('Here you go: {"groups":[{"title":"All","why":"","hunks":["f0h0"]}]} hope it helps', hunks).intents.map((g) => g.title)).toEqual(['All', 'Other changes'])
    expect(() => checkIntents('I would group these by theme.', hunks)).toThrow(RpcError)
    expect(() => checkIntents('{"title":"one"}', hunks)).toThrow(/wasn't JSON groups/)
  })

  it('never writes a hunk: a group names only ids of the diff', () => {
    const { intents } = checkIntents(answer([{ title: 'Sneaky', why: '', hunks: ['+console.log("hi")'] }]), hunks)
    expect(intents).toEqual([{ title: 'Other changes', why: 'Changes not placed in a group above.', hunks: ['f0h0', 'f0h1', 'f1h0', 'f2h0'] }])
  })
})

describe('kept groupings', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'intents-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })
  const kept = (title: string) => ({ intents: [{ title, why: '', hunks: ['f0h0'] }], model: 'anthropic/claude-haiku', at: 1 })

  it('keys by prompt version, model and diff', () => {
    expect(IntentCache.key('a/b', diff)).toMatch(/^[0-9a-f]{64}$/)
    expect(IntentCache.key('a/b', diff)).toBe(IntentCache.key('a/b', diff))
    expect(IntentCache.key('a/c', diff)).not.toBe(IntentCache.key('a/b', diff))
    expect(IntentCache.key('a/b', `${diff}\n`)).not.toBe(IntentCache.key('a/b', diff))
  })

  it('misses, then hits from memory and, once forgotten there, from its file', async () => {
    const key = IntentCache.key('m', diff)
    const cache = new IntentCache(dir)
    expect(await cache.get(key)).toBeUndefined()
    await cache.set(key, kept('One'))
    expect(await cache.get(key)).toEqual(kept('One'))
    expect(JSON.parse(await readFile(join(dir, `${key}.json`), 'utf8'))).toEqual(kept('One'))
    expect(await new IntentCache(dir).get(key)).toEqual(kept('One'))
  })

  it("is a miss for a file that doesn't read, said in the log", async () => {
    const key = IntentCache.key('m', diff)
    await writeFile(join(dir, `${key}.json`), '{oops')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await new IntentCache(dir).get(key)).toBeUndefined()
    expect(error).toHaveBeenCalledWith(expect.stringContaining("doesn't read"), expect.anything())
    error.mockRestore()
  })

  it('keeps at most so many files, the oldest deleted, and so many in memory', async () => {
    const cache = new IntentCache(dir, { memory: 2, files: 3 })
    const keys = ['a', 'b', 'c', 'd'].map((m) => IntentCache.key(m, diff))
    for (const [i, key] of keys.entries()) {
      await cache.set(key, kept(String(i)))
      const at = new Date(Date.now() - (10 - i) * 1000)
      await utimes(join(dir, `${key}.json`), at, at)
    }
    await cache.set(IntentCache.key('e', diff), kept('4'))
    const files = await readdir(dir)
    expect(files).toHaveLength(3)
    expect(files).not.toContain(`${keys[0]}.json`)
    expect(files).not.toContain(`${keys[1]}.json`)
  })
})

describe('grouping a diff', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'intents-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })
  const model = (text: string) => vi.fn(async (_request: CompletionRequest): Promise<Completion> => ({ text, model: 'anthropic/claude-haiku', truncated: false }))
  const groups = JSON.stringify([{ title: 'Parse hunks', why: 'Named.', hunks: ['f0h0', 'f0h1', 'f2h0'] }, { title: 'Draw them', why: 'Shown.', hunks: ['f1h0'] }])

  it("asks the thread's own model once, then answers from what it kept", async () => {
    const complete = model(groups)
    const grouper = intentGrouper({ complete, dir })
    const first = await grouper.group({ diff, model: 'm', thread: 't1', group: true })
    expect(first).toMatchObject({ state: 'grouped', diff, model: 'anthropic/claude-haiku', cached: false })
    expect(first.state === 'grouped' && first.intents.map((g) => g.title)).toEqual(['Parse hunks', 'Draw them'])
    expect(complete).toHaveBeenCalledTimes(1)
    expect(complete.mock.calls[0]![0]).toMatchObject({ thread: 't1', tier: 'thread' })
    expect(await grouper.group({ diff, model: 'm', thread: 't1' })).toMatchObject({ state: 'grouped', cached: true })
    // Another model is another grouping.
    await grouper.group({ diff, model: 'other', thread: 't1', group: true })
    expect(complete).toHaveBeenCalledTimes(2)
    // And kept across restarts, on disk.
    const again = model('[]')
    expect(await intentGrouper({ complete: again, dir }).group({ diff, model: 'm' })).toMatchObject({ state: 'grouped', cached: true })
    expect(again).not.toHaveBeenCalled()
  })

  it("never asks the model unless the user says to group; what's kept answers either way", async () => {
    const complete = model(groups)
    const grouper = intentGrouper({ complete, dir })
    expect(await grouper.group({ diff, model: 'm' })).toEqual({ state: 'ungrouped', diff })
    expect(complete).not.toHaveBeenCalled()
    expect(await grouper.group({ diff, model: 'm', group: true })).toMatchObject({ state: 'grouped', cached: false })
    expect(await grouper.group({ diff, model: 'm' })).toMatchObject({ state: 'grouped', cached: true })
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('asks once for a diff asked for twice meanwhile', async () => {
    const complete = model(groups)
    const grouper = intentGrouper({ complete, dir })
    const [a, b, c] = await Promise.all([grouper.group({ diff, model: 'm', group: true }), grouper.group({ diff, model: 'm', group: true }), grouper.group({ diff, model: 'm' })])
    expect(a).toEqual(b)
    // Looked at meanwhile without asking, it's the grouping under way.
    expect(c).toEqual(a)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('answers a look meanwhile with the grouping under way, though its read of what was kept comes back first', async () => {
    const complete = model(groups)
    const grouper = intentGrouper({ complete, dir })
    // The first read slow (a busy disk), the rest at once: the look's read is back before the grouping's.
    const read = grouper.cache.get.bind(grouper.cache)
    let first = true
    vi.spyOn(grouper.cache, 'get').mockImplementation(async (key) => {
      if (first) { first = false; await new Promise((done) => setTimeout(done, 50)) }
      return read(key)
    })
    const [a, c] = await Promise.all([grouper.group({ diff, model: 'm', group: true }), grouper.group({ diff, model: 'm' })])
    expect(a).toMatchObject({ state: 'grouped', cached: false })
    expect(c).toEqual(a)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('asks nothing of an empty diff, and says why a cut-off answer failed', async () => {
    const complete = model(groups)
    expect(await intentGrouper({ complete, dir }).group({ diff: '', model: 'm', group: true })).toEqual({ state: 'grouped', diff: '', intents: [], model: '', cached: false })
    expect(complete).not.toHaveBeenCalled()
    const cut = vi.fn(async (): Promise<Completion> => ({ text: '[{"title":"Pa', model: 'x/y', truncated: true }))
    await expect(intentGrouper({ complete: cut, dir }).group({ diff, model: 'm', group: true })).rejects.toThrow('x/y ran out of room grouping 4 hunks')
  })

  it("keys by the thread's model, else the machine's default", () => {
    expect(intentModel({ provider: 'anthropic', model: 'claude-opus' })).toBe('anthropic/claude-opus')
    expect(intentModel(undefined)).toBe('default')
  })

  it('uses resolved completion targets for upfront model info, cache keying, and unavailable errors', async () => {
    let target: { model: string; by: 'quick' | 'thread' } | { unavailable: { message: string; hint?: string } } = {
      model: 'openai/gpt-5.4-mini', by: 'quick',
    }
    const complete = vi.fn(async (): Promise<Completion> => ({ text: groups, model: 'model' in target ? target.model : '', truncated: false }))
    const grouper = intentGrouper({ complete, resolve: async () => target, dir })

    // Ungrouped answers with the resolved model before spending tokens.
    expect(await grouper.group({ diff, thread: 't1' })).toEqual({ state: 'ungrouped', diff, model: 'openai/gpt-5.4-mini', by: 'quick' })
    expect(complete).not.toHaveBeenCalled()

    // Grouped caches under the resolved Quick model, not a stale thread model.
    expect(await grouper.group({ diff, thread: 't1', group: true })).toMatchObject({ state: 'grouped', model: 'openai/gpt-5.4-mini', cached: false })
    expect(await grouper.group({ diff, thread: 't1' })).toMatchObject({ state: 'grouped', model: 'openai/gpt-5.4-mini', cached: true })

    // Changing the resolved Quick model invalidates the cache key.
    target = { model: 'anthropic/claude-haiku-4-5', by: 'quick' }
    expect(await grouper.group({ diff, thread: 't1' })).toEqual({ state: 'ungrouped', diff, model: 'anthropic/claude-haiku-4-5', by: 'quick' })

    // Unavailable reports upfront without asking the model, and rejects no_model if asked to group.
    target = { unavailable: { message: 'Antigravity threads need a Quick model for this', hint: 'Pick a Quick model in Settings.' } }
    expect(await grouper.group({ diff, thread: 't1' })).toEqual({ state: 'ungrouped', diff, unavailable: target.unavailable })
    await expect(grouper.group({ diff, thread: 't1', group: true })).rejects.toMatchObject({ kind: 'no_model', message: target.unavailable.message })
    expect(complete).toHaveBeenCalledTimes(1)
  })
})
