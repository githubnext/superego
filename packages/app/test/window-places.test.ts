// @vitest-environment happy-dom
// Starting a thread at a place an extension offers ("New cloud VM"): in a draft's machine menu and in New thread, under
// the machines; picked, its line and models are the place's; sent, the start is this computer's at once, asked for once
// however often it's sent, and hands over to the thread it becomes with what's typed. A kept machine that sleeps: woken
// as it's picked, started on by this computer. A start given up is the draft again, with its messages.
import { afterEach, expect, it } from 'vitest'
import { JOBS, type PlaceInfo } from '@superegotools/protocol'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { $, $$, asked, at, box, farm, held, home, inFarm, job, kept, MODELS, vm, VM } from './away-fakes.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const place: PlaceInfo = { id: 'cloud-machines.cubicle', label: 'New cloud VM', kind: VM }
const DESCRIBED = { note: 'main as it is on this computer', models: { catalog: { ...MODELS, models: MODELS.models.map((m) => ({ ...m, group: 'OpenRouter' })) }, from: 'keys', about: { OpenRouter: 'Key from the superego environment' } } }
const START = 'start.7'
const chip = () => $('.thread-draft [aria-label="Machine"]')
const items = () => $$('.machine-menu .superego-menu__item').map((el) => el.textContent)
const draftBox = () => $('.thread-draft textarea') as HTMLTextAreaElement

/** A window on the project's empty conversation, this computer offering a place, and whatever else is given. */
async function drafting({ start, others = [], methods = {}, values = {} }: { start?: (params: any) => unknown; others?: ReturnType<typeof kept>[]; methods?: Record<string, (params: any) => unknown>; values?: Record<string, unknown> } = {}) {
  const here = home({
    values,
    methods: {
      'place.list': () => [place], 'place.describe': () => DESCRIBED,
      'thread.start': start ?? (() => inFarm(START, 'Fix the wheel', { status: { state: 'working', msg: 'Starting a cloud VM' } })), ...methods,
    },
  })
  ui = await mountUi({ window: true, machines: [here, ...others] })
  await ui.until(() => Boolean($('[data-project="farm"]')), 'the project')
  $('[data-project="farm"]')!.click()
  await ui.until(() => Boolean(chip()), 'its draft, with a machine to pick')
  return here
}
const pick = async (name: string) => {
  chip()!.click()
  await ui!.until(() => items().some((i) => i?.startsWith(name)), `${name} listed`)
  await ui!.window!.click(name === 'New cloud VM' ? 'New cloud VMCubicle' : name)
  await ui!.settle()
}

it('lists a place under the machines, and starts there from this computer, once', async () => {
  let lost = true
  const here = await drafting({
    start: () => { if (lost) { lost = false; throw Object.assign(new Error('The answer was lost'), { kind: 'undecided' }) } return inFarm(START, 'Fix the wheel', { status: { state: 'working' } }) },
  })
  expect(asked(here.calls, 'place.list')[0]).toEqual({ cwd: '/dev/farm', project: 'farm' })
  chip()!.click()
  await ui!.until(() => items().length > 0, 'the menu')
  expect(items()).toEqual(['This computer✓', 'New cloud VMCubicle'])
  await ui!.window!.click('New cloud VMCubicle')
  await ui!.until(() => $('.thread-draft__where')?.textContent === 'main as it is on this computer', 'what it starts from')
  expect(asked(here.calls, 'place.describe')[0]).toEqual({ cwd: '/dev/farm', project: 'farm', place: place.id })
  expect(chip()?.textContent).toBe('New cloud VM')
  expect($('.thread-draft__title')?.textContent).toBe('Hamster Farm')
  // The models there'll be, whose key said by the place.
  $('.thread-draft [aria-label="Model"]')!.click()
  await ui!.until(() => Boolean($('.model-picker__popover')), 'the models')
  expect($('.model-picker__popover')?.textContent).toContain('Default · Claude Opus 5.6')
  expect($('.model-picker__about')?.textContent).toBe('Key from the superego environment')
  expect($('.model-picker__star')).toBeNull()
  await ui!.key('escape')

  await ui!.type('.thread-draft textarea', 'Fix the wheel')
  $('.thread-draft .composer__send')!.click()
  await ui!.until(() => $('.unsent-start')?.textContent?.includes('May have started: The answer was lost.') === true, 'nobody knows')
  expect(draftBox().value).toBe('')
  await ui!.window!.click('Try again')
  await ui!.until(() => asked(here.calls, 'thread.start').length === 2, 'asked again')
  const [first, second] = asked(here.calls, 'thread.start')
  // The same start both times: a thread like any, not the project's conversation, nor called what the project is.
  expect(first).toEqual({ cwd: '/dev/farm', place: place.id, prompt: 'Fix the wheel', requestId: expect.any(String) })
  expect(second).toEqual(first)

  here.setThreads([inFarm(START, 'Fix the wheel', { status: { state: 'working' } })])
  here.setValue('jobs', { [at('local', START)]: job() } as never)
  await ui!.until(() => $('.thread__title')?.textContent === 'Fix the wheel', 'the start, shown')
  const row = $(`[data-thread="local/${START}"]`)!
  expect(row.querySelector('.superego-list-item__trailing')?.textContent).toBe('starting')
  expect(row.querySelector('.own-mark')).not.toBeNull()
  expect(row.querySelector('.superego-status--working.is-quiet')).not.toBeNull()
})

it('says its models are known once it’s up, when it can’t say them, and which place failed to say anything', async () => {
  await drafting({ methods: { 'place.describe': () => ({ note: 'main as it is on this computer' }) } })
  await pick('New cloud VM')
  await ui!.until(() => $('.thread-draft [aria-label="Model"]')?.textContent === 'Default model', 'only the default')
  $('.thread-draft [aria-label="Model"]')!.click()
  await ui!.until(() => Boolean($('.model-picker__popover')), 'the models')
  expect($('.model-picker__popover')?.textContent).toContain('Known once it’s up')
  await ui!.unmount()
  await drafting({ methods: { 'place.describe': () => { throw new Error('No key') } } })
  await pick('New cloud VM')
  await ui!.until(() => Boolean($('.thread-draft__problem')?.textContent?.includes('No key')), 'why it can’t say')
})

it('says the start’s own model while it’s being made, not this computer’s default', async () => {
  const starting = (rest: object) => inFarm(START, 'Fix the wheel', { status: { state: 'working' }, ...rest })
  const here = home({ threads: [starting({})], values: { [JOBS]: { [at('local', START)]: job() } } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: START } })
  const chips = () => $$('.dock .start-chip, .dock [aria-label="Model"]').map((el) => el.textContent)
  await ui.until(() => Boolean(box()), 'the start')
  await ui.settle()
  expect(chips()).toEqual(['Default model'])
  here.setThreads([starting({ chosen: { model: 'anthropic/haiku', thinking: 'high' } })])
  await ui.until(() => chips()[0] === 'Claude Haiku 5', 'the one picked')
  expect(chips()).toEqual(['Claude Haiku 5', 'high thinking'])
  // One this computer hasn't got.
  here.setThreads([starting({ chosen: { model: 'openrouter/z-ai/glm-5' } })])
  await ui.until(() => chips()[0] === 'z-ai/glm-5', 'by its id')
})

it('names the start’s model as the place it was picked at does, though this computer hasn’t got it', async () => {
  const ROUTED = '~anthropic/claude-haiku-latest'
  const catalog = { ...MODELS, models: [{ value: ROUTED, label: 'Claude Haiku (latest)', group: 'OpenRouter', thinking: [] }] }
  for (const from of ['a draft', 'New thread']) {
    const starting = inFarm(START, 'Fix the wheel', { status: { state: 'working' }, chosen: { model: ROUTED } })
    const here = await drafting({ start: () => starting, methods: { 'place.describe': () => ({ note: 'main', models: { catalog, from: 'keys' } }) } })
    if (from === 'a draft') await pick('New cloud VM')
    else {
      await ui!.key('mod+n')
      await ui!.until(() => Boolean($('.new-thread__machines')), 'New thread')
      await ui!.window!.click('New cloud VM · Cubicle')
    }
    const within = from === 'a draft' ? '.thread-draft' : '.new-thread'
    await ui!.until(() => $(`${within} [aria-label="Model"]`)?.textContent !== 'Loading…', 'its models')
    $(`${within} [aria-label="Model"]`)!.click()
    await ui!.until(() => $$('.model-picker__popover [role="option"]').some((el) => el.textContent?.includes('Claude Haiku (latest)')), 'the model listed')
    $$('.model-picker__popover [role="option"]').find((el) => el.textContent?.includes('Claude Haiku (latest)'))!.click()
    await ui!.settle()
    await ui!.type(`${within} textarea`, 'Fix the wheel')
    await ui!.key('mod+enter')
    if (from === 'a draft') $('.thread-draft .composer__send')?.click()
    await ui!.until(() => asked(here.calls, 'thread.start').length === 1, `started from ${from}`)
    expect(asked(here.calls, 'thread.start')[0].model).toBe(ROUTED)
    here.setThreads([starting])
    here.setValue('jobs', { [at('local', START)]: job() } as never)
    await ui!.until(() => $('.dock [aria-label="Model"]')?.textContent === 'Claude Haiku (latest)', `named, from ${from}`)
    // Another picked since, as the start asked: not that one's name.
    here.setThreads([{ ...starting, chosen: { model: 'openrouter/z-ai/glm-5' } }])
    await ui!.until(() => $('.dock [aria-label="Model"]')?.textContent === 'z-ai/glm-5', 'the other')
    await ui!.unmount()
    localStorage.clear()
  }
  ui = undefined
})

it('hands a start over to the thread it becomes, with what’s typed to it, and no gap', async () => {
  const start = inFarm(START, 'Fix the wheel', { status: { state: 'working' } })
  const here = home({ threads: [start], values: { [JOBS]: { [at('local', START)]: job() } } })
  const machine = vm({ state: 'connected', threads: [], entry: { thread: START } })
  ui = await mountUi({ window: true, machines: [here, machine], select: { thread: START } })
  await ui.until(() => Boolean(box()), 'the start')
  await ui.type('.dock .composer textarea', 'and the speed too')
  // Its thread is said before it's listed: the start stays until it is.
  here.setThreads([{ ...start, movedTo: { machine: 'vm', thread: '12' } }])
  await ui.settle()
  expect($(`[data-thread="local/${START}"]`)).not.toBeNull()
  machine.setThreads([inFarm('12', 'Fix the wheel', {}, '/home/me/farm')])
  await ui.settle()
  expect($(`[data-thread="local/${START}"]`)).toBeNull()
  expect($('[data-thread="vm/12"]')?.classList.contains('is-selected')).toBe(true)
  expect(box().value).toBe('and the speed too')
})

it('puts a start given up back in its draft, its messages in the box and their files with them, then forgets it', async () => {
  const file = { name: 'wheel.png', mimeType: 'image/png', data: 'AAAA' }
  const here = home({
    threads: [inFarm(START, 'Fix the wheel')],
    values: { held: { [at('local', START)]: [held('m1', 'Fix the wheel', { prompt: true }), held('m2', 'like this', { attachments: [{ name: 'wheel.png', mimeType: 'image/png', bytes: 3 }] })] } },
    methods: { 'place.list': () => [place], 'thread.withdraw': ({ submission, done }: { submission: string; done?: boolean }) => done ? null : { status: 'withdrawn', returned: submission === 'm1' ? { content: 'Fix the wheel', attachments: [] } : { content: 'like this', attachments: [file] } }, 'thread.forget': () => null },
  })
  ui = await mountUi({ window: true, machines: [here] })
  await ui.until(() => Boolean($(`[data-thread="local/${START}"]`)), 'the start')
  expect($(`[data-thread="local/${START}"] .superego-list-item__trailing`)?.textContent).toBe('not started')
  $(`[data-thread="local/${START}"]`)!.click()
  await ui.until(() => draftBox()?.value === 'Fix the wheel\n\nlike this', 'its messages')
  await ui.until(() => asked(here.calls, 'thread.forget').length === 1, 'forgotten')
  expect($('.thread-draft .attachment__name')?.textContent).toBe('wheel.png')
  expect(asked(here.calls, 'thread.withdraw')).toEqual([{ thread: START, submission: 'm1' }, { thread: START, submission: 'm1', done: true }, { thread: START, submission: 'm2' }, { thread: START, submission: 'm2', done: true }])
})

it('wakes a kept machine as it’s picked, and starts on it through this computer while it’s not up', async () => {
  const machine = kept({ threads: [], methods: { 'profile.list': () => { throw new Error('asleep') } } })
  const here = await drafting({ others: [machine], methods: { 'machine.wake': () => null }, values: { projects: [farm('/dev/farm', { conversationProfile: '' })] } })
  await ui!.key('mod+n')
  await ui!.until(() => Boolean($('.new-thread__machines')), 'New thread')
  expect($$('.new-thread__machines .superego-segmented__item').map((el) => el.textContent)).toEqual(['This computer', 'hetzner', 'New cloud VMCubicle'])
  await ui!.window!.click('hetzner')
  expect(asked(here.calls, 'machine.wake')).toEqual([{ id: 'kept' }])
  await ui!.type('.new-thread textarea', 'Fix the wheel')
  await ui!.key('mod+enter')
  await ui!.until(() => asked(here.calls, 'thread.start').length === 1, 'started')
  expect(asked(here.calls, 'thread.start')[0]).toEqual({ cwd: '/home/me/farm', place: 'kept', prompt: 'Fix the wheel', requestId: expect.any(String) })
  expect(asked(machine.calls, 'thread.start')).toEqual([])
})

it('starts at a place from New thread, what it starts from where the folder was', async () => {
  const here = await drafting()
  await ui!.key('mod+n')
  await ui!.until(() => Boolean($('.new-thread__machines')), 'New thread')
  await ui!.window!.click('New cloud VM · Cubicle')
  await ui!.until(() => $('.new-thread__path')?.textContent === 'main as it is on this computer', 'what it starts from')
  await ui!.until(() => Boolean($('.new-thread .start-summary')?.textContent?.includes('OpenRouter')), 'whose models')
  await ui!.type('.new-thread textarea', 'Fix the wheel')
  await ui!.key('mod+enter')
  await ui!.until(() => asked(here.calls, 'thread.start').length === 1, 'started')
  expect(asked(here.calls, 'thread.start')[0]).toEqual({ cwd: '/dev/farm', place: place.id, prompt: 'Fix the wheel', requestId: expect.any(String) })
})
