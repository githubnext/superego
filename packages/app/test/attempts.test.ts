// @vitest-environment happy-dom
// Attempts (renderer/attempts.ts): each its own record, with its id, words, files and call, whatever becomes of the
// others; and what's taken back from this computer's queue (taking.ts) said to be had only once it is.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Attachment, Json } from '@superegotools/protocol'
import type { Dispatch } from '../src/renderer/actions.tsx'
import { ask, begin, dismiss, isUnknown, moveAttempts, resetAttempts, takeOff, type Attempt } from '../src/renderer/attempts.ts'
import { localEntries, readLocalState } from '../src/renderer/local-state.ts'
import { FILES_KEPT, resetDraftFiles } from '../src/renderer/prompt-state.ts'
import { takeBackInto } from '../src/renderer/taking.ts'

beforeEach(() => { localStorage.clear(); resetAttempts(); resetDraftFiles(); vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

const file = (size = 4): Attachment => ({ name: 'a.png', mimeType: 'image/png', data: 'A'.repeat(size) })
const failed = (kind: string) => Object.assign(new Error(kind), { kind })
const kept = () => localEntries<Attempt>('attempt.').sort((a, b) => a.since - b.since)
const send = (text: string, files: Attachment[] = [], box?: string) => begin('t', { machine: 'm', method: 'thread.send', params: { thread: '1', text } }, files, box ? { box } : {})
/** What's asked, and how each is answered: thrown, when it's an error. */
const asking = (...answers: unknown[]) => {
  const calls: { method: string; params: Record<string, Json>; machine: string | undefined }[] = []
  const dispatch = (async (method: string, params: Record<string, Json>, at: { machine?: string }) => {
    calls.push({ method, params, machine: at.machine })
    const answer = answers.shift()
    if (answer instanceof Error) throw answer
    return answer
  }) as unknown as Dispatch
  return { calls, dispatch }
}

it('keeps one nobody answered as it was, over a reload: asked again, it’s the same call', async () => {
  const { calls, dispatch } = asking(failed('undecided'), { submission: 's' })
  const id = send('Fix it', [file()])
  expect(await ask(dispatch, id, 'test')).toBeUndefined()
  resetAttempts()
  expect(kept()).toMatchObject([{ id, state: 'unknown', files: [file()] }])
  expect(await ask(dispatch, id, 'test', { again: true })).toEqual({ answer: { submission: 's' } })
  expect(calls[1]).toEqual(calls[0])
  expect(calls[0]).toEqual({ method: 'thread.send', machine: 'm', params: { thread: '1', text: 'Fix it', attachments: [file()], requestId: id } })
  expect(kept()).toEqual([])
})

it('gives a refused one back to who sent it, unless they’re gone; asked again, a refusal settles nothing', async () => {
  const { dispatch } = asking(failed('no_model'), failed('no_model'), failed('busy'))
  await expect(ask(dispatch, send('One'), 'test')).rejects.toMatchObject({ kind: 'no_model' })
  expect(kept()).toEqual([])
  const id = send('Two')
  expect(await ask(dispatch, id, 'test', { gone: () => true })).toBeUndefined()
  expect(kept()).toMatchObject([{ id, state: 'refused', why: 'no_model' }])
  expect(await ask(dispatch, id, 'test', { again: true })).toBeUndefined()
  expect(kept()).toMatchObject([{ id, state: 'unknown', why: 'busy' }])
})

it('knows what an error says of whether it arrived', () => {
  expect(['undecided', 'closed', 'timeout', 'internal', 'error'].map((kind) => isUnknown(failed(kind)))).toEqual([true, true, true, true, true])
  // Said before anything went, or by what refused it.
  expect(['disconnected', 'restarting', 'no_model', 'archived'].map((kind) => isUnknown(failed(kind)))).toEqual([false, false, false, false])
  expect(isUnknown(Object.assign(failed('internal'), { data: { threadNotCreated: true } }))).toBe(false)
  expect(isUnknown(new Error('before it was sent'))).toBe(false)
})

it('settles each alone: the same words twice are two, and one arriving leaves the rest', async () => {
  const { dispatch } = asking({})
  const [one, two, three] = [send('continue'), send('continue', [file()]), send('stop')]
  expect(new Set([one, two, three]).size).toBe(3)
  await ask(dispatch, one, 'test')
  expect(kept().map((a) => a.id)).toEqual([two, three])
  expect(takeOff(two)).toMatchObject({ files: [file()], call: { params: { text: 'continue' } } })
  dismiss(three, dispatch)
  expect(kept()).toEqual([])
})

it('isn’t stuck on its way when the storage can’t take what became of it', async () => {
  const { dispatch } = asking(failed('closed'))
  const id = send('Fix it')
  const full = small(0)
  try { await ask(dispatch, id, 'test') } finally { full() }
  expect(takeOff(id)).toMatchObject({ state: 'unknown' })
  // Settled in another window: nothing's asked.
  expect(await ask(dispatch, id, 'test', { again: true })).toBeUndefined()
})

it('goes with its thread to where that is now', async () => {
  const { calls, dispatch } = asking({})
  const id = send('Fix it')
  moveAttempts('t', 'u', { machine: 'vm', thread: '12' })
  expect(kept()).toMatchObject([{ id, key: 'u' }])
  await ask(dispatch, id, 'test')
  expect(calls[0]).toMatchObject({ machine: 'vm', params: { thread: '12', requestId: id } })
})

it('keeps the words of one whose files are too large to, and says which; whole while the page lives', async () => {
  const { calls, dispatch } = asking(failed('closed'), {})
  const large = [file(FILES_KEPT + 1)]
  const id = send('Look', large)
  await ask(dispatch, id, 'test')
  await ask(dispatch, id, 'test', { again: true })
  expect(calls[1]!.params.attachments).toEqual(large)
  send('Look', large)
  resetAttempts()
  expect(kept()).toMatchObject([{ files: [], lost: ['a.png'] }])
})

/** The queue: gives a message back as often as it's asked, until told it's had. */
const queue = (messages: Record<string, { content: string; attachments?: Attachment[] }>, fails: { send?: Error } = {}) => {
  const had: string[] = []
  const dispatch = (async (method: string, { submission, done }: { submission: string; done?: boolean }) => {
    if (method === 'thread.send') { if (fails.send) throw fails.send; return {} }
    if (method !== 'thread.withdraw') return null
    if (done) { had.push(submission); return null }
    const { content, attachments = [] } = messages[submission]!
    return { status: 'withdrawn', returned: { content, attachments } }
  }) as unknown as Dispatch
  return { had, dispatch }
}
const INTO = { words: 'draft.x', files: 'x' }
const AT = { machine: 'm', thread: '1' }

/** A storage that takes no entry longer than `most` characters. */
function small(most: number) {
  const real = localStorage
  vi.stubGlobal('localStorage', new Proxy(real, { get(of, key) {
    if (key === 'setItem') return (name: string, value: string) => { if (value.length > most) throw new DOMException('full', 'QuotaExceededError'); of.setItem(name, value) }
    const is = Reflect.get(of, key)
    return typeof is === 'function' ? is.bind(of) : is
  } }))
  return () => vi.stubGlobal('localStorage', real)
}

it('says it has a message only once the storage has its words, and keeps what was there when it can’t', async () => {
  const { had, dispatch } = queue({ m1: { content: 'A'.repeat(2_000) }, m2: { content: 'short' } })
  const put = small(1_000)
  try {
    await expect(takeBackInto(AT, 'm1', INTO, dispatch)).rejects.toThrow('storage is full')
    expect([had, readLocalState('draft.x', '', { shared: true })]).toEqual([[], ''])
    // On record still, to be asked for again.
    expect(localEntries('taking.')).toHaveLength(1)
    await takeBackInto(AT, 'm2', INTO, dispatch)
    expect([had, readLocalState('draft.x', '', { shared: true })]).toEqual([['m2'], 'short'])
  } finally { put() }
  const none = small(0)
  try { await expect(takeBackInto(AT, 'm3', INTO, dispatch)).rejects.toThrow('storage is full') } finally { none() }
})

it('says it has a large file only as the very message that carries it arrives', async () => {
  const large = file(FILES_KEPT + 1)
  const fails = { send: failed('closed') as Error | undefined }
  const { had, dispatch } = queue({ m1: { content: 'Look', attachments: [large] } }, fails as never)
  await expect(takeBackInto(AT, 'm1', INTO, dispatch)).rejects.toThrow('too large to keep')
  const carries = send('Look', [large], 'x')
  const other = send('And another', [], 'x')
  delete fails.send
  await ask(dispatch, other, 'test')
  expect(had).toEqual([])
  fails.send = failed('closed')
  await ask(dispatch, carries, 'test')
  expect(had).toEqual([])
  delete fails.send
  await ask(dispatch, carries, 'test', { again: true })
  await vi.waitFor(() => expect(had).toEqual(['m1']))
})
