// @vitest-environment happy-dom
// What the user wrote, whatever becomes of its answer (renderer/attempts.ts, unsent.tsx, taking.ts, start-once.ts): one
// nobody answered is listed where it was sent from, by itself, to send again as it was, take back or dismiss, over a
// reload too, a thread asked for as a message; one refused is in the box again, as ever; a conversation's first message
// waits for its machine; and messages taken back from this computer are acknowledged only once the window has them.
import { afterEach, expect, it, vi } from 'vitest'
import type { PlaceInfo } from '@superegotools/protocol'
import { mountUi, type MountOptions, type TestWindow } from '../../sdk/src/testing.ts'
import { draftFiles, FILES_KEPT, setDraftFiles } from '../src/renderer/prompt-state.ts'
import { $, $$, asked, at, box, held, home, inFarm, job, kept, vm, VM } from './away-fakes.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const file = { name: 'wheel.png', mimeType: 'image/png', data: 'AAAA' }
const place: PlaceInfo = { id: 'cloud', label: 'New cloud VM', kind: VM }
const text = (selector: string) => ($(selector) as HTMLTextAreaElement | null)?.value
/** An answer that comes when it's told to, or never. */
function later<T>() {
  let done!: (value: T) => void, fail!: (error: unknown) => void
  const promise = new Promise<T>((resolve, reject) => { done = resolve; fail = reject })
  return { promise, done, fail }
}
/** The page gone and a new one opened, the window's storage as it was left. */
async function reload(options: MountOptions) {
  await ui!.unmount()
  const kept = localStorage
  vi.stubGlobal('localStorage', new Proxy(kept, { get: (of, key) => { const is = key === 'clear' ? () => {} : Reflect.get(of, key); return typeof is === 'function' ? is.bind(of) : is } }))
  try { ui = await mountUi(options) } finally { vi.stubGlobal('localStorage', kept) }
  return ui
}
const write = async (words: string) => { await ui!.type('.dock .composer textarea', words); await ui!.key('enter') }

/** The link went under a call: nobody knows whether it was done. */
const lost = (words = 'The link dropped') => Object.assign(new Error(words), { kind: 'undecided' })
const unsent = () => $$('.held-message, .unsent-start').map((el) => (el.querySelector('.msg--user, .unsent-start__words') as HTMLElement).textContent)
const press = async (row: number, words: string) => {
  const button = [...$$('.held-message, .unsent-start')[row]!.querySelectorAll('button')].find((b) => b.textContent === words)!
  button.click()
  await ui!.settle()
}
const openNew = async () => { await ui!.key('mod+n'); await ui!.until(() => Boolean($('.new-thread__machines')), 'New thread') }

it('keeps two messages nobody answered apart over a reload, each sent again as itself, and no third', async () => {
  let up = false
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => up ? { submission: 's' } : new Promise(() => {}) } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await write('First')
  await write('Second')
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'both on their way')
  expect(unsent()).toEqual([])
  const sent = asked(here.calls, 'thread.send')
  await reload({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => unsent().length === 2, 'both, unanswered')
  expect([unsent(), box().value]).toEqual([['First', 'Second'], ''])
  up = true
  await press(0, 'Send again')
  await ui.until(() => unsent().length === 1, 'the first answered')
  await press(0, 'Send again')
  await ui.until(() => unsent().length === 0, 'the second too')
  expect(asked(here.calls, 'thread.send').slice(2)).toEqual(sent)
})

it('leaves the box alone for one nobody answered: written on in, taken back to change, or dismissed', async () => {
  const answers: unknown[] = [lost(), {}, lost(), {}, {}]
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => { const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer } } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await write('continue')
  await ui.until(() => unsent().length === 1, 'listed')
  expect([box().value, $('.composer__error')]).toEqual(['', null])
  expect($('.held-message__failed')?.textContent).toBe('May not have arrived: The link dropped.')
  await write('stop')
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'another')
  expect(unsent()).toEqual(['continue'])
  await press(0, 'Dismiss')
  expect(unsent()).toEqual([])
  await write('go')
  await ui.until(() => unsent().length === 1, 'another')
  await press(0, 'Take back')
  await ui.until(() => box().value === 'go', 'in the box')
  expect(unsent()).toEqual([])
  box().focus()
  await ui.key('enter')
  await write('go')
  await ui.until(() => asked(here.calls, 'thread.send').length === 5, 'sent, and the same words again')
  const ids = asked(here.calls, 'thread.send').map((p) => p.requestId)
  expect(new Set(ids).size).toBe(5)
})

it('puts a refused message back in the box, as ever; with another thread shown by then, it’s listed in its own', async () => {
  const answer = later<unknown>()
  const refused = () => Object.assign(new Error('No model is signed in'), { kind: 'no_model' })
  let first = true
  const here = home({ threads: [inFarm('1', 'One'), inFarm('2', 'Two')], methods: { 'thread.send': () => { if (first) { first = false; throw refused() } return answer.promise } } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await write('Fix it')
  await ui.until(() => Boolean($('.composer__error')), 'why')
  expect([box().value, unsent()]).toEqual(['Fix it', []])
  await ui.key('enter')
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'on its way')
  await ui.select({ thread: '2' })
  await ui.type('.dock .composer textarea', 'Mine')
  answer.fail(refused())
  await ui.settle()
  expect([box().value, unsent(), $('.composer__error')]).toEqual(['Mine', [], null])
  await ui.select({ thread: '1' })
  await ui.until(() => unsent().length === 1, 'in its own thread')
  expect($('.held-message__failed')?.textContent).toBe('Not sent: No model is signed in.')
})

it('lists a message lost after its start became a thread in that thread, sent again there', async () => {
  const answer = later<unknown>()
  const start = inFarm('start.7', 'Fix it', { status: { state: 'working' } })
  const here = home({ threads: [start], values: { jobs: { [at('local', 'start.7')]: job() } }, methods: { 'thread.send': () => answer.promise } })
  const machine = vm({ state: 'connected', threads: [], entry: { thread: 'start.7' }, methods: { 'thread.send': () => ({ submission: 's' }) } })
  ui = await mountUi({ window: true, machines: [here, machine], select: { thread: 'start.7' } })
  await ui.until(() => Boolean(box()), 'the start')
  await write('And the README')
  await ui.until(() => asked(here.calls, 'thread.send').length === 1, 'on its way')
  here.setThreads([{ ...start, movedTo: { machine: 'vm', thread: '12' } }])
  machine.setThreads([inFarm('12', 'Fix it')])
  await ui.settle()
  answer.fail(lost())
  await ui.until(() => unsent().length === 1, 'in the thread it became')
  await press(0, 'Send again')
  await ui.until(() => asked(machine.calls, 'thread.send').length === 1, 'sent there')
  expect(asked(machine.calls, 'thread.send')[0]).toMatchObject({ thread: '12', requestId: asked(here.calls, 'thread.send')[0].requestId })
})

it('asks again for a start as it was first asked for, though its machine is up by then', async () => {
  let once = true
  const here = home({ methods: { 'machine.wake': () => null, 'thread.start': () => { if (once) { once = false; throw lost() } return inFarm('start.7', 'Fix it', { status: { state: 'working' } }) } } })
  const machine = kept({ threads: [], methods: { 'thread.start': () => inFarm('99', 'Fix it') } })
  ui = await mountUi({ window: true, machines: [here, machine] })
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  await openNew()
  await ui.window!.click('hetzner')
  await ui.type('.new-thread textarea', 'Fix the wheel')
  await ui.key('mod+enter')
  await ui.until(() => unsent().length === 1, 'nobody answered')
  expect([text('.new-thread textarea'), $('.new-thread__error')]).toEqual(['', null])
  await ui.setMachine('kept', { state: 'connected', sleep: undefined } as never)
  await ui.settle()
  await press(0, 'Try again')
  await ui.until(() => asked(here.calls, 'thread.start').length === 2, 'asked again')
  const [first, second] = asked(here.calls, 'thread.start')
  expect(first.place).toBe('kept')
  expect(second).toEqual(first)
  expect(asked(machine.calls, 'thread.start')).toEqual([])
  await ui.until(() => !$('.new-thread'), 'shown, New thread closed')
})

it('asks again for a cloud start after a reload as it was, though the places can’t be listed', async () => {
  let places = true
  const here = home({ methods: { 'place.list': () => { if (places) return [place]; throw new Error('No places') }, 'place.describe': () => ({ note: 'main' }), 'thread.start': () => { throw lost() } } })
  const options = { window: true, machines: [here] }
  ui = await mountUi(options)
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  await openNew()
  await ui.window!.click('New cloud VM · Cubicle')
  await ui.type('.new-thread textarea', 'Fix the wheel')
  setDraftFiles('newThread', [file])
  await ui.settle()
  await ui.key('mod+enter')
  await ui.until(() => unsent().length === 1, 'nobody answered')
  places = false
  await reload(options)
  await ui.key('mod+n')
  await ui.until(() => unsent().length === 1, 'listed still')
  expect([unsent(), text('.new-thread textarea'), draftFiles('newThread')]).toEqual([['Fix the wheel'], '', []])
  await press(0, 'Try again')
  await ui.until(() => asked(here.calls, 'thread.start').length === 2, 'asked again')
  const [first, second] = asked(here.calls, 'thread.start')
  expect(first).toMatchObject({ place: 'cloud', attachments: [file] })
  expect(second).toEqual(first)
})

it('keeps New thread’s files over a reload before it’s asked for', async () => {
  const options = { window: true, machines: [home()] }
  ui = await mountUi(options)
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread')), 'New thread')
  await ui.type('.new-thread textarea', 'Fix the wheel')
  setDraftFiles('newThread', [file])
  await reload(options)
  await ui.key('mod+n')
  await ui.until(() => text('.new-thread textarea') === 'Fix the wheel' && $('.new-thread .attachment__name')?.textContent === 'wheel.png', 'as it was')
})

it('starts another while one is on its way, neither touching the other’s record nor its words', async () => {
  const answers = [later<unknown>(), later<unknown>()]
  const given = [...answers]
  const here = home({ methods: { 'place.list': () => [place], 'thread.start': () => given.shift()!.promise } })
  ui = await mountUi({ window: true, machines: [here] })
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  await openNew()
  await ui.type('.new-thread textarea', 'One')
  await ui.key('mod+enter')
  await ui.until(() => asked(here.calls, 'thread.start').length === 1, 'the first')
  // On its way, it's in the box as it was; closed and opened again, it's listed, and the box is another's.
  expect([text('.new-thread textarea'), unsent()]).toEqual(['One', []])
  await ui.key('escape')
  await ui.until(() => !$('.new-thread'), 'closed')
  await openNew()
  expect([text('.new-thread textarea'), unsent(), $('.unsent-start')?.textContent?.includes('Starting…')]).toEqual(['', ['One'], true])
  await ui.type('.new-thread textarea', 'Two')
  await ui.key('mod+enter')
  await ui.until(() => asked(here.calls, 'thread.start').length === 2, 'the second')
  answers[1]!.fail(lost())
  await ui.until(() => $$('.unsent-start').length === 2 && $$('.unsent-start')[1]!.textContent!.includes('Try again'), 'the second unknown')
  await ui.type('.new-thread textarea', 'Three')
  answers[0]!.fail(lost())
  await ui.until(() => $$('.unsent-start button').filter((b) => b.textContent === 'Try again').length === 2, 'both')
  expect([unsent(), text('.new-thread textarea')]).toEqual([['One', 'Two'], 'Three'])
  const [one, two] = asked(here.calls, 'thread.start')
  expect(one.requestId).not.toBe(two.requestId)
})

// "yes", sent again on purpose after an answer was lost, is another message, wherever it's written: nothing is ever taken
// for the one before it by its words.
const ids = (calls: Parameters<typeof asked>[0], what: string) => asked(calls, what).map((p) => p.requestId as string)
const losing = () => { let first = true; return () => { if (first) { first = false; throw lost() } } }

it('sends the same words again on purpose as another message, the first unanswered, dismissed or taken back and cleared', async () => {
  const answers: unknown[] = [lost(), {}, lost(), {}, lost(), {}, lost(), {}]
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => { const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer } } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  const twice = async (between: () => Promise<unknown>) => {
    await write('yes')
    await ui!.until(() => unsent().length === 1, 'unanswered')
    await between()
    await write('yes')
    await ui!.settle()
    if (unsent().length) await press(0, 'Dismiss')
  }
  await twice(async () => {})
  await twice(() => press(0, 'Dismiss'))
  await twice(async () => { await press(0, 'Take back'); await ui!.type('.dock .composer textarea', '') })
  // Sent as it came back, too: Send again is for the same one.
  await twice(() => press(0, 'Take back'))
  expect(ids(here.calls, 'thread.send')).toHaveLength(8)
  expect(new Set(ids(here.calls, 'thread.send')).size).toBe(8)
})

it('starts another thread for the same words asked for again on purpose, from New thread and from a draft', async () => {
  const lose = losing()
  const loseDraft = losing()
  let from = lose
  let made = 0
  const here = home({ values: { projects: [] }, methods: { 'thread.start': () => { from(); return inFarm(String(++made), 'yes') } } })
  ui = await mountUi({ window: true, machines: [here] })
  const newOne = async () => {
    await ui!.key('mod+n')
    await ui!.until(() => Boolean($('.new-thread textarea')), 'New thread')
    await ui!.type('.new-thread textarea', 'yes')
    await ui!.key('mod+enter')
  }
  await newOne()
  await ui.until(() => unsent().length === 1, 'unanswered')
  await ui.key('escape')
  await ui.until(() => !$('.new-thread'), 'closed')
  await newOne()
  await ui.until(() => made === 1, 'another')
  expect(new Set(ids(here.calls, 'thread.start')).size).toBe(2)

  from = loseDraft
  await ui.dispatch('thread.draft', { machine: 'local', cwd: '/dev/farm' })
  await ui.until(() => Boolean($('.thread-draft textarea')), 'a draft')
  await ui.type('.thread-draft textarea', 'yes')
  await ui.key('enter')
  await ui.until(() => unsent().length === 1, 'unanswered there')
  await ui.type('.thread-draft textarea', 'yes')
  await ui.key('enter')
  await ui.until(() => made === 2, 'another there')
  expect(new Set(ids(here.calls, 'thread.start')).size).toBe(4)
})

it('sends the same words from another window as another message, the first listed there too, until it’s settled in either', async () => {
  const lose = losing()
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => { lose(); return {} } } })
  const options = { window: true, machines: [here], select: { thread: '1' } }
  ui = await mountUi(options)
  await ui.until(() => Boolean(box()), 'the composer')
  await write('yes')
  await ui.until(() => unsent().length === 1, 'unanswered')
  // Another window, on the same storage.
  await reload(options)
  await ui.until(() => unsent().length === 1, 'listed there')
  expect(box().value).toBe('')
  await write('yes')
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'sent')
  expect(new Set(ids(here.calls, 'thread.send')).size).toBe(2)
  expect(unsent()).toEqual(['yes'])
  // Settled in the first one: gone here as it's heard.
  const key = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).find((k) => k.includes('attempt.'))!
  localStorage.removeItem(key)
  window.dispatchEvent(new StorageEvent('storage', { key }))
  await ui.until(() => unsent().length === 0, 'gone here')
})

it('starts a project’s conversation once its machine is up, once; and says why when it can’t be woken', async () => {
  let refuse = false
  const here = home({ values: { projects: [] }, methods: { 'machine.wake': () => { if (refuse) throw new Error('Cubicle says no'); return null } } })
  const machine = kept({ threads: [], methods: { 'thread.start': () => inFarm('99', 'Hamster Farm', {}, '/home/me/farm') } })
  ui = await mountUi({ window: true, machines: [here, machine] })
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  $('[data-project="farm"]')!.click()
  await ui.until(() => Boolean($('.thread-draft textarea')), 'its conversation')
  await ui.type('.thread-draft textarea', 'Hello')
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread-draft__starting')), 'waiting')
  expect(asked(machine.calls, 'thread.start')).toEqual([])
  await ui.setMachine('kept', { state: 'waking' })
  await ui.settle()
  await ui.setMachine('kept', { state: 'connected', sleep: undefined } as never)
  await ui.until(() => asked(machine.calls, 'thread.start').length > 0, 'started')
  await ui.settle()
  expect(asked(machine.calls, 'thread.start')).toHaveLength(1)
  expect(asked(machine.calls, 'thread.start')[0]).toMatchObject({ prompt: 'Hello', conversation: true })

  await ui.unmount()
  refuse = true
  ui = await mountUi({ window: true, machines: [here, kept({ threads: [] })] })
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  $('[data-project="farm"]')!.click()
  await ui.until(() => Boolean($('.thread-draft textarea')), 'its conversation')
  await ui.type('.thread-draft textarea', 'Hello')
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread-draft__error')?.textContent?.includes('Cubicle says no')), 'why')
  expect($('.thread-draft__starting')).toBeNull()
  expect(($('.thread-draft textarea') as HTMLTextAreaElement).disabled).toBe(false)
})

/** This computer's queue as far as taking back goes: the same answer until it's acknowledged. */
function taking(place: string, messages: ReturnType<typeof held>[], files: Record<string, (typeof file)[]>, fail: { answer?: number; done?: number } = {}) {
  const gone: string[] = []
  const here = home({
    values: { held: { [place]: messages } },
    methods: {
      'place.list': () => [], 'thread.forget': () => null,
      'thread.withdraw': ({ submission, done }: { submission: string; done?: boolean }) => {
        const message = messages.find((m) => m.id === submission)!
        if (done) { if (fail.done) { fail.done--; throw new Error('The link dropped') } gone.push(submission); return null }
        here.setValue('held', { [place]: messages.filter((m) => m.id !== submission && !gone.includes(m.id)) } as never)
        if (fail.answer) { fail.answer--; throw new Error('The link dropped') }
        return { status: 'withdrawn', returned: { content: message.text, attachments: files[submission] ?? [] } }
      },
    },
  })
  return { here, gone }
}
const START = 'start.7'

it('takes a start’s files back though the answer was lost, once each, and only then says it has them', async () => {
  const { here, gone } = taking(at('local', START), [
    held('m1', 'Fix it', { prompt: true }), held('m2', 'like this', { attachments: [{ name: 'wheel.png', mimeType: 'image/png', bytes: 3 }] }),
  ], { m2: [file] }, { answer: 1, done: 1 })
  here.setThreads([inFarm(START, 'Fix it')])
  const options = { window: true, machines: [here] }
  ui = await mountUi({ ...options, select: { thread: START } })
  await ui.until(() => asked(here.calls, 'thread.withdraw').length > 0, 'asked for')
  await ui.settle()
  expect(asked(here.calls, 'thread.forget')).toEqual([])
  await reload(options)
  $(`[data-thread="local/${START}"]`)?.click()
  await ui.until(() => gone.length === 2, 'acknowledged')
  await ui.until(() => asked(here.calls, 'thread.forget').length === 1, 'forgotten')
  expect(text('.thread-draft textarea')).toBe('Fix it\n\nlike this')
  expect($$('.thread-draft .attachment__name').map((el) => el.textContent)).toEqual(['wheel.png'])
})

it('doesn’t say it has a file too large to keep, until what it went into is sent', async () => {
  const large = { ...file, data: 'A'.repeat(FILES_KEPT + 1) }
  const { here, gone } = taking(at('local', START), [held('m1', 'Look', { attachments: [{ name: 'wheel.png', mimeType: 'image/png', bytes: 3 }] })], { m1: [large] })
  here.setThreads([inFarm(START, 'Fix it')])
  ui = await mountUi({ window: true, machines: [here], select: { thread: START } })
  await ui.until(() => Boolean($('.superego-dialog')?.textContent?.includes('wheel.png')), 'said')
  expect($('.thread-draft .attachment__name')?.textContent).toBe('wheel.png')
  expect([gone, asked(here.calls, 'thread.forget')]).toEqual([[], []])
})

it('takes a gone thread’s message back only once there’s somewhere for it, files alone too, with nothing to go on from', async () => {
  const KEPT = 'kept.vm-daemon.12'
  const { here, gone } = taking(at('local', KEPT), [held('m1', '', { failed: 'The VM is gone', attachments: [{ name: 'wheel.png', mimeType: 'image/png', bytes: 3 }] })], { m1: [file] })
  const thread = inFarm(KEPT, 'Fix it', { archived: true, copy: { at: 1, ended: { title: 'The VM is gone' } } })
  const list = here.call
  here.call = async (method: string, params: any) => method === 'thread.list' && params?.archived ? [thread] : list(method, params)
  ui = await mountUi({ window: true, machines: [here], select: { thread: KEPT } })
  await ui.until(() => Boolean($('.held-message__back')), 'the message')
  await ui.window!.click('Take back')
  await ui.until(() => $('.thread-draft .attachment__name')?.textContent === 'wheel.png', 'in a draft')
  expect(gone).toEqual(['m1'])
})

it('leaves a gone thread’s message where it is when there’s no draft to be had of what was said', async () => {
  const KEPT = 'kept.vm-daemon.12'
  const { here } = taking(at('local', KEPT), [held('m1', 'And this', { failed: 'The VM is gone' })], {})
  const thread = inFarm(KEPT, 'Fix it', { archived: true, copy: { at: 1, ended: { title: 'Home', next: { cwd: '/dev/farm' } } } })
  const list = here.call
  here.call = async (method: string, params: any) => method === 'thread.list' && params?.archived ? [thread] : list(method, params)
  ui = await mountUi({ window: true, machines: [here], select: { thread: KEPT } })
  await ui.until(() => Boolean($('.held-message__back')), 'the message')
  await ui.window!.click('Take back')
  await ui.until(() => Boolean($('.held-message [role=alert]')), 'why not')
  expect(asked(here.calls, 'thread.withdraw')).toEqual([])
})
