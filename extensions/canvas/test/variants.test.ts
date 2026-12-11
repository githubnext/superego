// Prompt fan-out parsing & fallback, 429 retry with Retry-After/backoff/abort, and bounded concurrency.
import { describe, expect, it, vi } from 'vitest'
import type { Completion, CompletionRequest } from '@superegotools/daemon'
import { RpcError } from '@superegotools/protocol'
import { diversifyPrompt, fetchWith429Retry, parseRetryAfter, parseVariants, runWithConcurrency } from '../src/variants.ts'

describe('parseVariants', () => {
  it('parses plain JSON and markdown-fenced JSON arrays of exact length', () => {
    const raw = JSON.stringify([
      { label: 'Warm watercolor', prompt: 'A warm watercolor cat on paper' },
      { label: 'Bold woodcut', prompt: 'A bold black-and-white woodcut cat' },
    ])
    expect(parseVariants(raw, 2)).toEqual([
      { label: 'Warm watercolor', prompt: 'A warm watercolor cat on paper' },
      { label: 'Bold woodcut', prompt: 'A bold black-and-white woodcut cat' },
    ])
    expect(parseVariants(`\`\`\`json\n${raw}\n\`\`\``, 2)).toHaveLength(2)
    expect(parseVariants(`\`\`\`\n${raw}\n\`\`\``, 2)).toHaveLength(2)
  })

  it('rejects wrong length, empty prompts, or non-JSON', () => {
    expect(parseVariants('not json', 2)).toBeUndefined()
    expect(parseVariants('[{"label":"A","prompt":"One"}]', 2)).toBeUndefined()
    expect(parseVariants('[{"label":"A","prompt":"  "},{"label":"B","prompt":"Two"}]', 2)).toBeUndefined()
  })
})

describe('diversifyPrompt', () => {
  it('calls complete once with tier quick and returns distinct variants', async () => {
    const requests: CompletionRequest[] = []
    const complete = async (req: CompletionRequest): Promise<Completion> => {
      requests.push(req)
      return {
        model: 'openai/gpt-5-mini',
        truncated: false,
        text: JSON.stringify([
          { label: 'Minimal line art', prompt: 'Minimalist ink line art of a fox' },
          { label: 'Oil impasto', prompt: 'Textured oil impasto painting of a fox in autumn light' },
          { label: 'Retro risograph', prompt: 'Two-tone teal and orange risograph print of a fox' },
        ]),
      }
    }
    const out = await diversifyPrompt(complete, { prompt: 'A fox', n: 3, hasInputs: false, thread: 't1' }, new AbortController().signal)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ thread: 't1', tier: 'quick', maxTokens: 900, timeout: 20_000 })
    expect(out).toEqual([
      { label: 'Minimal line art', prompt: 'Minimalist ink line art of a fox' },
      { label: 'Oil impasto', prompt: 'Textured oil impasto painting of a fox in autumn light' },
      { label: 'Retro risograph', prompt: 'Two-tone teal and orange risograph print of a fox' },
    ])
  })

  it('falls back cleanly when complete throws or returns invalid JSON', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Expected errors (no_model / scripted): no error logged, falls back cleanly.
      const noModel = await diversifyPrompt(
        async () => { throw new RpcError('no_model', 'No quick model') },
        { prompt: 'A cat', n: 2, hasInputs: false },
        new AbortController().signal,
      )
      expect(noModel).toEqual([{ label: '', prompt: 'A cat' }, { label: '', prompt: 'A cat' }])
      expect(errSpy).not.toHaveBeenCalled()

      // Unexpected error: logged and falls back cleanly.
      const boom = await diversifyPrompt(
        async () => { throw new Error('upstream exploded') },
        { prompt: 'A cat', n: 2, hasInputs: false },
        new AbortController().signal,
      )
      expect(boom).toEqual([{ label: '', prompt: 'A cat' }, { label: '', prompt: 'A cat' }])
      expect(errSpy).toHaveBeenCalledTimes(1)

      // Invalid JSON: warned and falls back cleanly.
      const badJson = await diversifyPrompt(
        async () => ({ model: 'm', truncated: false, text: 'Here are 2 ideas: ...' }),
        { prompt: 'A cat', n: 2, hasInputs: true },
        new AbortController().signal,
      )
      expect(badJson).toEqual([{ label: '', prompt: 'A cat' }, { label: '', prompt: 'A cat' }])
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})

describe('fetchWith429Retry', () => {
  it('retries on 429 with Retry-After and exponential backoff, and succeeds on the next attempt', async () => {
    const waited: number[] = []
    let calls = 0
    const res = await fetchWith429Retry(
      async () => {
        calls++
        if (calls === 1) return new Response('slow down', { status: 429, headers: { 'retry-after': '2' } })
        if (calls === 2) return new Response('still busy', { status: 429 })
        return Response.json({ ok: true }, { status: 200 })
      },
      new AbortController().signal,
      { delays: [1500, 4000], wait: async (ms) => { waited.push(ms) } },
    )
    expect(calls).toBe(3)
    expect(res.status).toBe(200)
    expect(waited).toEqual([2000, 4000])
  })

  it('caps Retry-After at 15s and never retries 400/403 errors', async () => {
    expect(parseRetryAfter('60')).toBe(15_000)
    expect(parseRetryAfter('0')).toBe(0)
    expect(parseRetryAfter('invalid')).toBeUndefined()

    let calls = 0
    const res = await fetchWith429Retry(
      async () => { calls++; return new Response('forbidden', { status: 403 }) },
      new AbortController().signal,
      { delays: [10, 20], wait: async () => {} },
    )
    expect(calls).toBe(1)
    expect(res.status).toBe(403)
  })

  it('respects abort signal while waiting to retry', async () => {
    const ac = new AbortController()
    let calls = 0
    const promise = fetchWith429Retry(
      async () => {
        calls++
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '10' } })
      },
      ac.signal,
    )
    setTimeout(() => ac.abort(new Error('cancelled')), 20)
    await expect(promise).rejects.toThrow('cancelled')
    expect(calls).toBe(1)
  })
})

describe('runWithConcurrency', () => {
  it('caps in-flight workers to the given limit and preserves order', async () => {
    let active = 0
    let peak = 0
    const out = await runWithConcurrency([1, 2, 3, 4, 5], 2, async (item) => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 15))
      active--
      return item * 10
    })
    expect(peak).toBe(2)
    expect(out).toEqual([10, 20, 30, 40, 50])
  })
})
