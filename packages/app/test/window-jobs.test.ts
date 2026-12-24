// @vitest-environment happy-dom
// What this computer says of a thread at its transcript's end (renderer/job-row.tsx, away-asks.tsx): its job at work
// (step, how long, what it prints), failed with what to do, asking (in the thread, by ⌃1–⌃9; over the window for a
// dialog), each answered once with its token, one answered elsewhere just gone; the messages held for it; its machine
// on its way up, or not. A start given up, asked first. A machine kept. And a thread whose machine went with it.
import { afterEach, expect, it } from 'vitest'
import type { Job } from '@superegotools/protocol'
import { noteAsked } from '../src/renderer/asked-here.ts'
import { elapsed } from '../src/renderer/job-row.tsx'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { $, $$, asked, at, box, held, home, inFarm, job, kept, MODELS, vm } from './away-fakes.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })
const KEY = at('vm', '12')
const row = () => $('.thread .job-row')
type Options = { /** Asked for in this window. */ asked?: boolean; job?: Job; methods?: Record<string, (params: any) => unknown>; messages?: ReturnType<typeof held>[]; machine?: ReturnType<typeof vm> }
async function shown({ asked: mine, job: is, methods = {}, messages = [], machine = vm({ state: 'connected', texts: ['Two bugs'] }) }: Options = {}) {
  const here = home({ values: { jobs: is ? { [KEY]: is } : {}, held: { [KEY]: messages } }, methods: { 'job.answer': () => null, ...methods } })
  ui = await mountUi({ window: true, machines: [here, machine], select: { machine: 'vm', thread: '12' } })
  if (mine) noteAsked(KEY)
  await ui.until(() => Boolean($('.transcript')), 'the thread')
  return { here, machine }
}
const setJob = async (here: ReturnType<typeof home>, is?: Job) => { here.setValue('jobs', (is ? { [KEY]: is } : {}) as never); await ui!.settle() }

it('says how long something has gone on', () => {
  expect([0, 4_999, 5_000, 72_000, 3_723_000].map(elapsed)).toEqual(['', '', '0:05', '1:12', '1:02:03'])
})

it('shows a job at work: its step, how long, and what it prints as it does', async () => {
  let reads = 0
  const { here } = await shown({
    job: job({ detail: 'Running .agents/setup', since: Date.now() - 72_000, log: true }),
    methods: { 'job.log': ({ from }: { from: number }) => { reads++; return from ? { text: '', next: from } : { text: '\u001b[32m+ pnpm install\u001b[0m\n', next: 15 } } },
  })
  expect(row()?.querySelector('.job-row__title')?.textContent).toBe('Starting a cloud VM')
  expect(row()?.querySelector('.job-row__line')?.textContent).toMatch(/^Running \.agents\/setup1:1\dShow log$/)
  expect(reads).toBe(0)
  await ui!.window!.click('Show log')
  await ui!.until(() => $('.job-row__log')?.textContent === '+ pnpm install', 'what it printed')
  // What failed says so in the same place, with the ways on; one press answers once.
  await setJob(here, job({ state: 'failed', token: 't2', title: 'Couldn’t start a cloud VM', detail: 'Cubicle has no room.', choices: [{ id: 'again', label: 'Try again', style: 'primary' }, { id: 'here', label: 'Run on this computer' }] }))
  expect(row()?.getAttribute('role')).toBe('alert')
  expect($('[data-thread="vm/12"] .superego-status--error')).not.toBeNull()
  await ui!.window!.click('Run on this computer')
  expect(asked(here.calls, 'job.answer')).toEqual([{ job: 'j1', token: 't2', choice: 'here' }])
  expect($$('.job-row__actions button').every((b) => (b as HTMLButtonElement).disabled)).toBe(true)
})

it('asks in the thread, by a click or ⌃1–⌃9, the composer kept for the thread; another model from the whole menu', async () => {
  const which = job({ state: 'asking', title: 'Claude Opus 5.6 isn’t on this VM. Which model instead?', models: MODELS as never, choices: [
    { id: 'haiku', label: 'Claude Haiku 5', detail: 'OpenRouter' }, { id: 'other', label: 'Another model…', pick: 'model' }, { id: 'stop', label: 'Cancel', cancel: true },
  ] })
  const { here } = await shown({ job: which })
  // Its Cancel isn't an answer: it's in the thread's menu.
  expect($$('.job-ask .ask-option__label').map((el) => el.textContent)).toEqual(['Claude Haiku 5', 'Another model…'])
  expect($('.job-ask .ask-actions')).toBeNull()
  expect($('[data-thread="vm/12"] .superego-status--question')).not.toBeNull()
  expect(box().placeholder).toBe('Reply…')
  box().focus()
  await ui!.key('choice+2')
  await ui!.until(() => Boolean($('.model-picker__popover')), 'every model')
  expect(asked(here.calls, 'job.answer')).toEqual([])
  $$('.model-picker__item').find((el) => el.textContent?.includes('Opus'))!.click()
  await ui!.until(() => asked(here.calls, 'job.answer').length === 1, 'answered')
  expect(asked(here.calls, 'job.answer')).toEqual([{ job: 'j1', token: 't1', choice: 'other', value: 'anthropic/opus' }])
  // Asked again (another token), it can be answered again.
  await setJob(here, { ...which, token: 't2' })
  box().focus()
  await ui!.key('choice+1')
  await ui!.until(() => asked(here.calls, 'job.answer').length === 2, 'answered again')
  expect(asked(here.calls, 'job.answer')[1]).toEqual({ job: 'j1', token: 't2', choice: 'haiku' })
})

const commit = job({ what: 'archive', state: 'asking', dialog: true, title: 'Commit 2 files before archiving?', detail: 'Anything not committed is deleted with the VM.', items: ['src/wheel.mjs', 'test/offline.test.mjs'], choices: [
  { id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them', style: 'danger' }, { id: 'commit', label: 'Commit and archive', style: 'primary' },
] })

it('asks over the window, whichever thread is shown; answered in another window first, it just goes', async () => {
  const stale = () => { throw Object.assign(new Error('That was answered already'), { kind: 'stale' }) }
  const { here } = await shown({ asked: true, job: commit, methods: { 'job.answer': stale } })
  const dialog = () => $('.job-dialog')
  await ui!.until(() => Boolean(dialog()), 'the question')
  expect(dialog()!.textContent).toContain('Anything not committed is deleted with the VM.')
  expect($$('.job-dialog li').map((li) => li.textContent)).toEqual(['src/wheel.mjs', 'test/offline.test.mjs'])
  expect($('.thread .job-row, .thread .job-ask')).toBeNull()
  expect(box().placeholder).toBe('Archiving…')
  expect(box().disabled).toBe(true)
  await ui!.window!.click('Commit and archive')
  expect(asked(here.calls, 'job.answer')).toEqual([{ job: 'j1', token: 't1', choice: 'commit' }])
  await ui!.until(() => !dialog(), 'gone, with nothing said')
  // The next question is another; Escape is its Cancel.
  await setJob(here, { ...commit, token: 't2' })
  await ui!.until(() => Boolean(dialog()), 'asked again')
  await ui!.key('escape')
  await ui!.until(() => asked(here.calls, 'job.answer').length === 2, 'cancelled')
  expect(asked(here.calls, 'job.answer')[1]).toEqual({ job: 'j1', token: 't2', choice: 'cancel' })
})

it('asks over the window that archived alone; any other has it as a row, and can answer', async () => {
  const { here } = await shown({ job: commit, machine: vm({ state: 'connected', methods: { 'thread.archive': () => ({ notes: {} }) } }) })
  expect($('.job-dialog')).toBeNull()
  expect($$('.job-ask .ask-option__label').map((el) => el.textContent)).toEqual(['Commit and archive', 'Delete them'])
  await ui!.window!.click('Commit and archive')
  expect(asked(here.calls, 'job.answer')).toEqual([{ job: 'j1', token: 't1', choice: 'commit' }])
  await setJob(here)
  // Archived from this one: over it. Once that's over, the next is whoever's asks for it.
  $('.thread__archive')!.click()
  await ui!.settle()
  await setJob(here, { ...commit, token: 't2' })
  await ui!.until(() => Boolean($('.job-dialog')), 'over the window')
  await setJob(here)
  await setJob(here, { ...commit, token: 't3' })
  await ui!.until(() => Boolean($('.job-ask')) && !$('.job-dialog'), 'a row again')
})

it('keeps a machine that couldn’t be put away as it’s written to, then sends', async () => {
  const failed = job({ what: 'archive', state: 'failed', title: 'Not archived: no room', choices: [{ id: 'again', label: 'Try again', style: 'primary' }, { id: 'keep', label: 'Keep working', cancel: true }] })
  const { here, machine } = await shown({ job: failed, machine: vm({ state: 'connected', methods: { 'thread.send': () => ({ submission: 's' }) } }) })
  await ui!.type('.dock .composer textarea', 'One more thing')
  await ui!.key('enter')
  await ui!.until(() => asked(here.calls, 'job.answer').length === 1, 'kept')
  expect(asked(here.calls, 'job.answer')).toEqual([{ job: 'j1', token: 't1', choice: 'keep' }])
  // What was stopped is put back first: nothing's sent till it's over.
  await setJob(here, job({ what: 'archive', token: 't2', title: 'Keeping the VM' }))
  expect(box().placeholder).toBe('Keeping the VM…')
  expect(asked(machine.calls, 'thread.send')).toEqual([])
  await setJob(here)
  await ui!.until(() => asked(machine.calls, 'thread.send').length === 1, 'sent')
  expect(asked(machine.calls, 'thread.send')[0]).toMatchObject({ thread: '12', text: 'One more thing' })
  // It can't be put back: what's typed is back, and why.
  await setJob(here, { ...failed, token: 't3' })
  await ui!.type('.dock .composer textarea', 'And another')
  await ui!.key('enter')
  await ui!.until(() => asked(here.calls, 'job.answer').length === 2, 'kept again')
  await setJob(here, { ...failed, token: 't4', title: 'The VM is kept, but isn’t back up yet' })
  await ui!.until(() => Boolean($('.composer__error')?.textContent?.includes('isn’t back up yet')), 'why not')
  expect(box().value).toBe('And another')
  expect(asked(machine.calls, 'thread.send')).toHaveLength(1)
})

it('says why an answer couldn’t be given, and takes another', async () => {
  const { here } = await shown({ asked: true, job: commit, methods: { 'job.answer': () => { throw new Error('No daemon') } } })
  await ui!.until(() => Boolean($('.job-dialog')), 'the question')
  await ui!.window!.click('Delete them')
  await ui!.until(() => Boolean($('.job-dialog')?.textContent?.includes('No daemon')), 'why')
  expect(asked(here.calls, 'job.answer')).toHaveLength(1)
})

it('shows what’s held for a thread that sleeps, and takes one back to the composer', async () => {
  const { here, machine } = await shown({
    machine: vm({ state: 'waking', texts: ['Two bugs'], methods: { 'thread.withdraw': () => ({ status: 'withdrawn', returned: { content: 'And refuse that', attachments: [] } }) } }),
    messages: [held('m1', 'Good.', { sending: true }), held('m2', 'And refuse that')],
  })
  expect($$('.held-message').map((el) => el.dataset.state)).toEqual(['sending', 'waiting'])
  expect(row()?.textContent).toBe('Waking the VM')
  expect($('[data-thread="vm/12"] .superego-list-item__trailing')?.textContent).toBe('waking')
  await ui!.window!.click('Take back')
  await ui!.until(() => box().value === 'And refuse that', 'in the composer')
  expect(asked(machine.calls, 'thread.withdraw')).toEqual([{ thread: '12', submission: 'm2' }, { thread: '12', submission: 'm2', done: true }])
  // Refused, it says why, and holds up what's after it.
  here.setValue('held', { [KEY]: [held('m1', 'Good.', { failed: 'No model' }), held('m2', 'And that')] } as never)
  await ui!.until(() => Boolean($('.held-message__failed')), 'refused')
  expect($('.held-message__failed')?.textContent).toBe('Not sent: No model')
  expect($('[data-state="behind"] .held-message__foot')?.textContent).toContain('Waiting')
})

it('says a machine that couldn’t be woken, or stopped, and a copy that’s behind', async () => {
  const { here } = await shown({
    machine: vm({ threads: [inFarm('12', 'Fix it', { copy: { at: 1, behind: 'the link dropped' } }, '/home/me/farm')], entry: { sleep: { since: 1, problem: 'Cubicle says no' } } }),
    methods: { 'machine.wake': () => null },
  })
  await ui!.until(() => Boolean(row()), 'why')
  expect(row()?.querySelector('.job-row__title')?.textContent).toBe('Couldn’t wake the VM')
  expect($('.job-row__behind')?.textContent).toBe('The newest messages may be missing: the link dropped')
  await ui!.window!.click('Try again')
  expect(asked(here.calls, 'machine.wake')).toEqual([{ id: 'vm' }])
  await ui!.setMachine('vm', { sleep: { since: 1, pausing: true, problem: 'Still running, and may cost: Cubicle says no' } })
  await ui!.settle()
  expect(row()?.textContent).toBe('Couldn’t put the VM to sleepStill running, and may cost: Cubicle says no')
})

it('asks before giving up a start that runs, however it’s asked', async () => {
  const START = 'start.7'
  const here = home({
    threads: [inFarm(START, 'Fix the wheel', { status: { state: 'working' } })],
    values: { jobs: { [at('local', START)]: job({ choices: [{ id: 'cancel', label: 'Cancel', cancel: true }] }) } }, methods: { 'thread.archive': () => ({ notes: {} }) },
  })
  ui = await mountUi({ window: true, machines: [here], select: { thread: START } })
  await ui.until(() => Boolean($('.thread__archive')), 'the start')
  // Nothing of a thread's that isn't one yet: no snoozing it, renaming off.
  expect($('.thread__snooze')).toBeNull()
  $('.thread__archive')!.click()
  await ui.until(() => Boolean($('.superego-confirm')), 'asked')
  await ui.window!.click('Keep starting')
  expect(asked(here.calls, 'thread.archive')).toEqual([])
  $('.thread__archive')!.click()
  await ui.until(() => Boolean($('.superego-confirm')), 'asked again')
  await ui.window!.click('Stop')
  await ui.until(() => asked(here.calls, 'thread.archive').length === 1, 'given up')
})

it('takes the question back once there’s nothing to give up: it has started, or can’t be stopped any more', async () => {
  const START = 'start.7'
  const start = inFarm(START, 'Fix the wheel', { status: { state: 'working' } })
  const can = job({ choices: [{ id: 'cancel', label: 'Cancel', cancel: true }] })
  const here = home({ threads: [start], values: { jobs: { [at('local', START)]: can } }, methods: { 'thread.archive': () => ({ notes: {} }) } })
  const machine = vm({ state: 'connected', threads: [], entry: { thread: START } })
  ui = await mountUi({ window: true, machines: [here, machine], select: { thread: START } })
  await ui.until(() => Boolean($('.thread__archive')), 'the start')
  const ask = async () => { $('.thread__archive')!.click(); await ui!.until(() => Boolean($('.superego-confirm')), 'asked') }
  await ask()
  here.setValue('jobs', { [at('local', START)]: { ...can, choices: [] } } as never)
  await ui.until(() => !$('.superego-confirm'), 'gone: its thread is asked for')
  here.setValue('jobs', { [at('local', START)]: can } as never)
  await ui.settle()
  await ask()
  here.setThreads([{ ...start, movedTo: { machine: 'vm', thread: '12' } }])
  here.setValue('jobs', {} as never)
  machine.setThreads([inFarm('12', 'Fix the wheel')])
  await ui.until(() => !$('.superego-confirm'), 'gone: it has started')
  expect(asked(here.calls, 'thread.archive')).toEqual([])
})

it('keeps a thread’s own machine, by a name', async () => {
  const { here } = await shown({ methods: { 'machine.keep': () => null } })
  $('[data-thread="vm/12"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }))
  await ui!.until(() => Boolean($('.psb-thread-menu')), 'its menu')
  await ui!.window!.click('Keep this VM…')
  await ui!.until(() => Boolean($('.superego-prompt')), 'its name asked')
  await ui!.type('.superego-prompt input', 'hetzner')
  await ui!.window!.click('Keep')
  await ui!.until(() => !$('.superego-prompt'), 'kept')
  expect(asked(here.calls, 'machine.keep')).toEqual([{ id: 'vm', name: 'hetzner' }])
})

it('finds a thread whose machine went, reads it here, and goes on from it in a new one', async () => {
  const KEPT = 'kept.vm-daemon.12'
  const gone = inFarm(KEPT, 'Fix the offline earnings', { archived: true, copy: { at: 1, ended: {
    title: 'fix-offline-earnings is on this computer', detail: '2 commits. The VM is deleted.', next: { cwd: '/dev/farm', options: { worktrees: { base: 'fix-offline-earnings' } } },
  } } })
  const here = home({
    archived: [gone], texts: ['Two bugs'],
    methods: {
      'thread.where': () => ({ machine: 'local', thread: KEPT }), 'thread.forget': () => null, 'thread.withdraw': () => ({ status: 'withdrawn', returned: { content: 'And the README', attachments: [] } }),
      'thread.handoffDraft': () => ({ cwd: '/dev/farm', title: 'x', prompt: 'Where we were: …', source: { thread: KEPT, title: 'x', runtime: 'Superego' }, omitted: { attachments: 0, images: 0, truncated: false } }),
    },
  })
  ui = await mountUi({ window: true, machines: [here], select: { machine: 'vm', thread: '12' } })
  await ui.until(() => Boolean(row()), 'the copy kept of it')
  expect(asked(here.calls, 'thread.where')).toEqual([{ machine: 'vm', thread: '12' }])
  expect(row()?.textContent).toBe('fix-offline-earnings is on this computer2 commits. The VM is deleted.')
  expect($('.titlebar__archived')?.textContent).toBe('Archived')
  expect($('.titlebar__actions, .thread__unarchive')).toBeNull()
  expect(box().placeholder).toBe('Archived: read only')
  // A message it never took goes with it: there's no composer here to take it back to.
  here.setValue('held', { [at('local', KEPT)]: [held('m9', 'And the README', { failed: 'The VM is gone' })] } as never)
  await ui.until(() => Boolean($('.held-message__back')), 'what it never took')
  await ui.window!.click('Take back')
  await ui.until(() => ($('.thread-draft textarea') as HTMLTextAreaElement | null)?.value === 'Where we were: …\n\nAnd the README', 'a draft with it')
  await ui.select({ thread: KEPT })
  for (const key of Object.keys(localStorage)) if (key.includes('draft.new.')) localStorage.removeItem(key)
  await ui.window!.click('Continue in new thread')
  await ui.until(() => ($('.thread-draft textarea') as HTMLTextAreaElement | null)?.value === 'Where we were: …', 'a draft of what was said')
  expect($('.thread-draft__title')?.textContent).toBe('Fix the offline earnings')
  expect($('.thread-draft__where')?.textContent).toBe('/dev/farm · from fix-offline-earnings')
})

it('wakes and deletes a kept machine from Settings, asking first', async () => {
  let changed = true
  const here = home({ methods: { 'machine.wake': () => null, 'job.answer': () => null, 'machine.delete': () => { if (changed) { changed = false; throw Object.assign(new Error('It changed'), { kind: 'stale' }) } return null } } })
  ui = await mountUi({ window: true, machines: [here, kept({ entry: { remote: { route: 'x', enabled: true, ssh: false } } })] })
  await ui.key('mod+,')
  await ui.until(() => Boolean($('.settings__nav')), 'Settings')
  await ui.window!.click('Manage machines…')
  await ui.until(() => Boolean($('[data-machine="kept"] .machine-row__menu')), 'its row')
  expect($('[data-machine="kept"] input')).toBeNull()
  $('[data-machine="kept"] .machine-row__menu')!.click()
  await ui.until(() => Boolean($('.superego-menu')), 'its menu')
  expect($$('.superego-menu .superego-menu__item').map((el) => el.textContent)).toEqual(['Settings', 'Wake', 'Delete…'])
  await ui.window!.click('Delete…')
  await ui.until(() => Boolean($('.superego-confirm')), 'asked')
  await ui.window!.click('Delete')
  // Not what was agreed to any more: said, and asked again.
  await ui.until(() => Boolean($('.superego-confirm')?.textContent?.includes('It changed')), 'why not')
  await ui.window!.click('Delete')
  await ui.until(() => !$('.superego-confirm'), 'deleted')
  expect(asked(here.calls, 'machine.delete')).toEqual([{ id: 'kept', thread: null }, { id: 'kept', thread: null }])
  // What's on it comes home first, and is asked about: its job, on its row, as a thread's archive is.
  here.setValue('jobs', { 'kept/': job({ what: 'archive', title: 'Deleting hetzner', detail: 'Bringing its branches to this computer' }) } as never)
  await ui.until(() => Boolean($('[data-machine="kept"] .job-row')), 'how it goes')
  expect($('[data-machine="kept"] .job-row')?.textContent).toContain('Bringing its branches to this computer')
  // Messages never sent hold it up: taken back from the same row.
  here.setValue('jobs', { 'kept/': job({ what: 'delete', state: 'failed', token: 't2', title: 'Not deleted: 2 messages weren’t sent', choices: [{ id: 'again', label: 'Try again', style: 'primary' }, { id: 'back', label: 'Take them back' }, { id: 'keep', label: 'Keep it', cancel: true }] }) } as never)
  await ui.until(() => Boolean($('[data-machine="kept"] .job-row--failed')), 'why it isn’t')
  await ui.window!.click('Take them back')
  expect(asked(here.calls, 'job.answer')).toEqual([{ job: 'j1', token: 't2', choice: 'back' }])
})
