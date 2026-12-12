// @vitest-environment happy-dom
// The browser's asks in a window, as the thread's cards (permissions): whether the agent may use a site, and files
// going into a page there, drawn at the end of the thread with the agent's questions, a line above the composer for the
// oldest. Allow is where ↑ lands, Always allow a deliberate pick; words typed say no, telling the agent why. Answered,
// it's gone, kept in the deck's History; the gate of a page the agent opened there answers the same ask.
import { afterEach, expect, it } from 'vitest'
import type { Json } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
// The agent's questions, as agent-ui asks them (not a dependency of browser's: its source, as a sibling).
import agentUi from '../../agent-ui/src/ui.tsx'
import browser from '../src/ui.tsx'
import { ANSWER, ASKS, BROWSER, type SiteAsk } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const box = () => $('.composer textarea') as HTMLTextAreaElement
const cards = () => $$('.thread .ask')
const line = () => $('.dock .answering')?.textContent ?? ''
const active = () => $('.ask .ask-option.is-active .ask-option__label')?.textContent
const option = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('.ask-option')].find((b) => b.querySelector('.ask-option__label')?.textContent === label)
const answers = (m: ReturnType<typeof fakeMachine>) => m.calls.filter((c) => c.method === 'action.run' && c.params.id === ANSWER).map((c) => c.params.params)

const thread = testThread({ id: 't1' })
const site: SiteAsk = { id: 'a1', thread: 't1', site: 'github.com', url: 'https://github.com/mikker/ledger/issues/new', pane: 'p7', at: 2 }
const upload: SiteAsk = { id: 'u1', thread: 't1', site: 'github.com', files: ['/Users/me/ledger/report.csv', '/Users/me/ledger/.env'], at: 3 }

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

/** The window, with `values`; `desktop`: in the app (its web views), which keeps "Always allow" itself. */
async function shown(values: Record<string, Json>, { desktop = false } = {}) {
  const m = fakeMachine({ extensions: ['browser', 'agent-ui'], threads: [thread], values: desktop ? {} : values, methods: { 'action.run': () => null } })
  ui = await mountUi({ window: true, extensions: [agentUi, browser], machines: [m], select: { thread: thread.id } })
  if (desktop) {
    window.superego.webView = (() => ({})) as never
    for (const [key, value] of Object.entries(values)) for (const [scope, list] of Object.entries(value as Record<string, Json>)) m.setValue(key, list, scope)
  }
  await ui.until(() => cards().length > 0 && line() !== '', 'the ask in the thread')
  return m
}
/** What the window told the app itself: "Always allow", for a machine's threads. */
const toldApp = () => ui!.calls.filter((c) => c.machine === 'app' && c.method.startsWith('app.sites.'))

it('asks whether the agent may use a site at the end of the thread; ↑ lands on Allow, Always only on purpose', async () => {
  const m = await shown({ [ASKS]: { t1: [site] } }, { desktop: true })
  const card = cards()[0]!
  expect(card.dataset.card).toBe('t1/browser/a1')
  expect(card.dataset.tone).toBe('permission')
  expect(card.querySelector('.ask__label')!.textContent).toBe('Permission')
  expect(card.querySelector('.ask__question')!.textContent).toBe('Let the agent use github.com?')
  expect(card.querySelector('.ask__face')!.textContent).toContain('It would act as you there, with your sign-ins.')
  expect(card.querySelector('.ask__face .blocks-kv')!.textContent).toBe(`Page${site.url}`)
  expect(cards()[0]!.querySelectorAll('.ask-option__label').length).toBe(3)
  expect(line()).toBe('Answering:Let the agent use github.com?')
  expect(box().placeholder).toBe('Or tell the agent what to do instead…')
  // Nothing of it over the composer but that line.
  expect($('.dock')!.textContent).not.toContain('It would act as you there')
  box().focus()
  await ui!.key('up')
  expect(active()).toBe('Allow')
  await ui!.key('down')
  expect(active()).toBe("Don't allow")
  await ui!.key('down')
  expect(active()).toBeUndefined()
  option('Always allow', cards()[0]!)!.click()
  await ui!.until(() => answers(m).length === 1, 'the answer')
  // The app keeps it, for this machine's threads, told by the user's click; the daemon hears the thread's answer.
  expect(toldApp()).toEqual([{ machine: 'app', method: 'app.sites.allowAgent', params: { machine: m.id, site: 'github.com' } }])
  expect(answers(m)).toEqual([{ id: 'a1', answer: 'always' }])
  await ui!.until(() => m.deck('thread-t1').history.length === 1, 'kept')
  expect(m.deck('thread-t1').history[0]).toMatchObject({
    key: 't1/browser/a1', how: 'answered', answer: { option: 2, label: 'Always allow' }, kind: 'Permission', tone: 'permission', title: 'Let the agent use github.com?',
    face: [{ type: 'markdown', text: 'It would act as you there, with your sign-ins.' }, { type: 'kv', items: [{ label: 'Page', value: site.url }] }],
  })
  // Answered, it's gone from the thread and the line.
  m.setValue(ASKS, [], 't1')
  await ui!.until(() => !cards().length && !line(), 'gone')
  expect(box().placeholder).not.toBe('Or tell the agent what to do instead…')
})

it('offers no Always where no app can keep it (a phone, a browser)', async () => {
  await shown({ [ASKS]: { t1: [site] } })
  expect([...cards()[0]!.querySelectorAll('.ask-option__label')].map((l) => l.textContent)).toEqual(['Allow', "Don't allow"])
})

it('asks before files go into a page on another site: the files in full, Allow or not, never always; words say no', async () => {
  const m = await shown({ [ASKS]: { t1: [upload] } })
  const card = cards()[0]!
  expect(card.querySelector('.ask__question')!.textContent).toBe('Let the agent upload report.csv, .env to github.com?')
  // The files in full.
  expect(card.querySelector('.ask__face .blocks-code code')!.textContent).toBe('/Users/me/ledger/report.csv\n/Users/me/ledger/.env')
  expect([...card.querySelectorAll('.ask-option__label')].map((l) => l.textContent)).toEqual(['Allow', "Don't allow"])
  await ui!.type('.composer textarea', 'Only the report, please')
  await ui!.key('enter')
  await ui!.until(() => answers(m).length === 1, 'the answer')
  expect(answers(m)).toEqual([{ id: 'u1', answer: 'deny', message: 'Only the report, please' }])
  await ui!.until(() => m.deck('thread-t1').history.length === 1, 'kept')
  expect(m.deck('thread-t1').history[0]).toMatchObject({ key: 't1/browser/u1', how: 'answered', answer: { text: 'Only the report, please' } })
})

it("stacks with the agent's questions in the order asked, the composer answering the oldest", async () => {
  const question = { id: 'q1', thread: 't1', at: 1, tool: 'ask_user', question: 'Which issue?', options: [{ label: 'The first' }, { label: 'The last' }] }
  const m = await shown({ [ASKS]: { t1: [site, upload] }, 'agent-ui.waiting': { t1: [question] } })
  await ui!.until(() => cards().length === 3, 'three waiting')
  expect(cards().map((c) => c.dataset.ask)).toEqual(['q1', 'a1', 'u1'])
  expect(cards().map((c) => c.querySelector('.ask__place')?.textContent)).toEqual(['1 of 3', '2 of 3', '3 of 3'])
  expect(line()).toBe('Answering:Which issue?1 of 3')
  // The site's by a click meanwhile; the question still the composer's.
  option('Allow', cards()[1])!.click()
  await ui!.until(() => answers(m).length === 1, 'allowed')
  expect(answers(m)).toEqual([{ id: 'a1', answer: 'allow' }])
  m.setValue(ASKS, [upload], 't1')
  await ui!.until(() => cards().length === 2 && line() === 'Answering:Which issue?1 of 2', 'the site answered')
  // The question answered, the upload is next, ⌃1 allowing it.
  m.setValue('agent-ui.waiting', [], 't1')
  await ui!.until(() => line() === 'Answering:Let the agent upload report.csv, .env to github.com?', 'the upload next')
  box().focus()
  await ui!.key('choice+1')
  await ui!.until(() => answers(m).length === 2, 'the upload allowed')
  expect(answers(m)[1]).toEqual({ id: 'u1', answer: 'allow' })
})

it('asks in the gate of the page the agent opened there too, answered there', async () => {
  const m = fakeMachine({ threads: [thread], values: { [ASKS]: { t1: [site] } }, methods: { 'action.run': () => null } })
  ui = await mountUi({ extensions: [browser], machines: [m] })
  window.superego.webView = undefined
  window.superego.forward = undefined
  const gate = await ui.render({ thread: 't1', pane: { id: 'p7', kind: BROWSER, params: { url: site.url! }, by: 'agent' } })
  expect(gate.text()).toContain('Let the agent use github.com?')
  expect(gate.text()).not.toContain('Open page')
  await gate.click("Don't allow")
  expect(answers(m)).toEqual([{ id: 'a1', answer: 'deny' }])
  await gate.unmount()
  // Nothing asked: the gate's Open page.
  m.setValue(ASKS, [], 't1')
  const plain = await ui.render({ thread: 't1', pane: { id: 'p7', kind: BROWSER, params: { url: site.url! }, by: 'agent' } })
  expect(plain.text()).toContain('Open page')
})
