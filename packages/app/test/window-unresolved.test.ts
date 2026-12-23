// @vitest-environment happy-dom
// What the user wrote, whatever becomes of its answer (renderer/message-ids.ts, taking.ts, start-once.ts): two messages
// on their way at once each their own; a start asked for again as it was first asked for, whatever its machine does
// meanwhile; New thread's files and place over a reload; a conversation's first message waiting for its machine; and
// messages taken back from this computer acknowledged only once the window has them.
import { afterEach, expect, it, vi } from 'vitest'
import type { PlaceInfo } from '@superegotools/protocol'
import { mountUi, type MountOptions, type TestWindow } from '../../sdk/src/testing.ts'
import { FILES_KEPT } from '../src/renderer/message-ids.ts'
import { setDraftFiles } from '../src/renderer/prompt-state.ts'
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

it('keeps each of two messages on their way: one arriving leaves the other to be put back after a reload, as itself', async () => {
  const answers = [later<unknown>(), later<unknown>()]
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => answers.shift()?.promise ?? { submission: 's' } } })
  const [first] = answers
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await write('First')
  await write('Second')
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'both on their way')
  first!.done({ submission: 's1' })
  await ui.settle()
  const second = asked(here.calls, 'thread.send')[1]
  await reload({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => box()?.value === 'Second', 'the one nobody answered for')
  await ui.key('enter')
  await ui.until(() => asked(here.calls, 'thread.send').length === 3, 'sent again')
  expect(asked(here.calls, 'thread.send')[2]).toEqual(second)
})

it('sends the same words twice as two messages', async () => {
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => new Promise(() => {}) } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await write('continue')
  await write('continue')
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'both')
  const [one, two] = asked(here.calls, 'thread.send')
  expect(two.requestId).not.toBe(one.requestId)
})

it('says it was sent once it’s changed: the same words written afresh later are another message', async () => {
  let fails = true
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => { if (fails) { fails = false; throw new Error('The link dropped') } return { submission: 's' } } } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await write('continue')
  await ui.until(() => box().value === 'continue', 'back')
  await write('stop')
  await ui.settle()
  await write('continue')
  await ui.until(() => asked(here.calls, 'thread.send').length === 3, 'all three')
  const ids = asked(here.calls, 'thread.send').map((p) => p.requestId)
  expect(new Set(ids).size).toBe(3)
})

it('brings a message that fails after its start became a thread back to that thread', async () => {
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
  answer.fail(new Error('The link dropped'))
  await ui.until(() => box()?.value === 'And the README', 'in the thread’s own composer')
  box().focus()
  await ui.key('enter')
  await ui.until(() => asked(machine.calls, 'thread.send').length === 1, 'sent there')
  expect(asked(machine.calls, 'thread.send')[0].requestId).toBe(asked(here.calls, 'thread.send')[0].requestId)
})

it('asks again for a start as it was first asked for, though its machine is up by then', async () => {
  let lost = true
  const here = home({ methods: { 'machine.wake': () => null, 'thread.start': () => { if (lost) { lost = false; throw new Error('The answer was lost') } return inFarm('start.7', 'Fix it', { status: { state: 'working' } }) } } })
  const machine = kept({ threads: [], methods: { 'thread.start': () => inFarm('99', 'Fix it') } })
  ui = await mountUi({ window: true, machines: [here, machine] })
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__machines')), 'New thread')
  await ui.window!.click('hetzner')
  await ui.type('.new-thread textarea', 'Fix the wheel')
  await ui.key('mod+enter')
  await ui.until(() => Boolean($('.new-thread__error')), 'lost')
  await ui.setMachine('kept', { state: 'connected', sleep: undefined } as never)
  await ui.settle()
  await ui.key('mod+enter')
  await ui.until(() => asked(here.calls, 'thread.start').length === 2, 'asked again')
  const [first, second] = asked(here.calls, 'thread.start')
  expect(first.place).toBe('kept')
  expect(second).toEqual(first)
  expect(asked(machine.calls, 'thread.start')).toEqual([])
})

it('keeps New thread’s files and where it was to go over a reload, and asks for the same start', async () => {
  const here = home({ methods: { 'place.list': () => [place], 'place.describe': () => ({ note: 'main' }), 'thread.start': () => { throw new Error('The answer was lost') } } })
  const options = { window: true, machines: [here] }
  ui = await mountUi(options)
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__machines')), 'New thread')
  await ui.window!.click('New cloud VM · Cubicle')
  await ui.type('.new-thread textarea', 'Fix the wheel')
  setDraftFiles('newThread', [file])
  await ui.settle()
  expect($('.new-thread .attachment__name')?.textContent).toBe('wheel.png')
  await ui.key('mod+enter')
  await ui.until(() => Boolean($('.new-thread__error')), 'lost')
  await reload(options)
  await ui.key('mod+n')
  await ui.until(() => text('.new-thread textarea') === 'Fix the wheel' && $('.new-thread .attachment__name')?.textContent === 'wheel.png', 'as it was')
  await ui.until(() => $('.new-thread__path')?.textContent === 'main', 'where it was to go')
  await ui.key('mod+enter')
  await ui.until(() => asked(here.calls, 'thread.start').length === 2, 'asked again')
  const [first, second] = asked(here.calls, 'thread.start')
  expect(first).toMatchObject({ place: 'cloud', attachments: [file] })
  expect(second).toEqual(first)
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
