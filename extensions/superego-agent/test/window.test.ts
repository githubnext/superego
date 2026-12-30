// @vitest-environment happy-dom
// The Superego agent in the window, over a real daemon: its word on first-run setup (what to ask it for, where it is, a way in), opened
// from the sidebar's Superego row; gone when the agent is switched off there.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { defineTask } from '@earendil-works/pi-durable'
import { defineDaemonExtension, type DaemonExtension } from '@superegotools/daemon'
import { mountUi, testDaemon, fakeMachine, testThread, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { defineUiExtension, h, HomeRow, HomeSection, useAllThreads, useHomeAsk, useSelection, type SlotProps } from '@superegotools/app/ui'
import { superegoAgent } from '../src/daemon.ts'
import agentUi from '../src/ui.tsx'
import { MODELS } from '../src/shared.ts'
import { BRIEFING_ASK } from '../src/briefing.tsx'
import { obj } from '@earendil-works/pi-schema'
import { FEATURES, ONBOARDED, type ActionLogEntry, type ModelCatalog, type SettingsSnapshot, type ThreadInfo } from '@superegotools/protocol'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await daemon?.close()
  daemon = undefined
})

it('says on setup what to ask the agent for and where it is, and opens it', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent()] })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.registry.router.dispatch('app.setup')
  // On the model that works, with the welcome and the extensions' switches after it (there while it looks, too).
  await ui.until(() => Boolean($('.setup__bubble')) && Boolean($('.superego-agent__welcome')), 'the model saying hi, and the welcome')
  expect($('.superego-agent__welcome p')!.textContent).toBe('Tell Superego test what you want — a tool, a pane, a board — and it builds it for you. It lives at the foot of the sidebar.')
  expect($('.setup__extensions')).not.toBeNull()
  // Its mark is Superego's own, as its row at the sidebar's foot has it.
  expect($('.superego-agent__welcome-mark svg')?.getAttribute('viewBox')).toBe($('.psb-superego svg')?.getAttribute('viewBox'))

  $$('.superego-agent__welcome button').find((b) => b.textContent === 'Open Superego test')!.click()
  await ui.until(() => !$('.setup'), 'setup put away for the agent')
  await ui.until(() => $('.psb-superego')?.classList.contains('is-selected') === true, "the sidebar's Superego row lit")
  // ⌘0 opens it too: from another thread, back to it.
  const other = await daemon.thread('hi')
  await ui.select({ thread: other.id })
  await ui.until(() => !$('.psb-superego')?.classList.contains('is-selected'), 'another thread shown')
  await ui.press('mod+0')
  await ui.until(() => $('.psb-superego')?.classList.contains('is-selected') === true, 'Superego again, by ⌘0')
})

it('goes from setup when the agent is switched off there', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent()] })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.registry.router.dispatch('app.setup')
  await ui.until(() => Boolean($('.superego-agent__welcome')), 'the welcome')
  // The extensions' list comes after the welcome, once their settings are listed: wait for its link, not the welcome.
  const showAll = () => $$('.setup__extensions .setup__link').find((b) => b.textContent?.startsWith('Show all'))
  await ui.until(() => Boolean(showAll()), 'Show all')
  showAll()!.click()
  await ui.until(() => Boolean($('[data-extension="superego-agent"] [role="switch"]')), 'the switches')
  $('[data-extension="superego-agent"] [role="switch"]')!.click()
  await ui.until(() => !$('.superego-agent__welcome'), 'the welcome gone')
  // No Superego row at the sidebar's foot, nor ⌘0 to open it.
  await ui.until(() => !$('.psb-superego'), 'the Superego row gone')
  expect(ui.registry.router.offered('superego-agent.open')).toBe(false)
  expect((await daemon.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.values['extensions.superego-agent']).toBe(false)
  expect($('[data-extension="superego-agent"] [role="switch"]')!.getAttribute('aria-checked')).toBe('false')
})

/** A Home section of every listed thread, each row's button asking the agent to look at it. */
const listing = defineUiExtension({
  name: 'listing',
  setup(superego) {
    superego.slot('home.section', ({ machines }: SlotProps['home.section']) => {
      const threads = useAllThreads()
      const { select } = useSelection()
      const ask = useHomeAsk()
      const all = machines.flatMap((m) => (threads[m.id] ?? []).map((t) => ({ m, t })))
      if (!all.length) return null
      return h(HomeSection, {
        title: 'Listed', chip: 'listed', count: all.length,
        children: all.map(({ m, t }) => h(HomeRow, {
          key: t.id, title: t.title, onClick: () => select({ machine: m.id, thread: t.id }),
          ...(ask ? { action: { label: 'Look', onClick: () => ask.ask(`Look at ${ask.ref(m.id, t.id)}`) } } : {}),
        })),
      })
    })
  },
})

const prompt = () => $<HTMLTextAreaElement>('.dock .composer textarea')

it("is Home: the briefing while its conversation is empty, a row's ask in its composer, and a row going to its thread", async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  const other = await daemon.thread(undefined, { title: 'Other work' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi, listing] })
  await ui.until(() => Boolean($('.psb-superego')), "the sidebar's Superego row")
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.thread .home .home-section')), 'Home on its page')
  expect($$('.thread .home-row__title').map((r) => r.textContent)).toEqual(['Other work'])
  expect($$('[role="progressbar"], [aria-busy="true"]')).toEqual([])
  expect($$('.superego-agent-modes .superego-segmented__item').map((b) => b.textContent)).toEqual(['Ask Superego test', 'New thread'])

  $('.thread .home-row__action')!.click()
  await ui.until(() => prompt()?.value === `Look at @thread:${other.id}`, "the row's ask in the composer")
  $('.thread .home-row__button')!.click()
  await ui.until(() => $('.thread__title')?.textContent === 'Other work', 'the row went to its thread')
})

it('folds Home into a strip once you talk to it, and starts a thread of its own in New thread', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  await daemon.thread(undefined, { title: 'Other work' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi, listing] })
  await ui.until(() => Boolean($('.psb-superego')), "the sidebar's Superego row")
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.thread .home')), 'the briefing')
  await ui.type('.dock .composer textarea', 'Hello')
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread .home-strip .home-chip')) && !$('.thread .home'), 'the strip, once talking')
  expect($('.home-chip')!.textContent).toBe('1listed')

  $$('.superego-agent-modes .superego-segmented__item').find((b) => b.textContent === 'New thread')!.click()
  await ui.until(() => prompt()?.placeholder === 'What should a new thread work on?', 'New thread mode')
  await ui.type('.dock .composer textarea', 'Tidy the changelog')
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread__title')) && $('.thread__title')!.textContent !== 'Superego test' && !$('.superego-agent-modes'), 'the new thread shown')
  const threads = await daemon.call<{ title: string }[]>('thread.list', {})
  expect(threads.map((t) => t.title)).toHaveLength(2)
})

it('starts a thread of its own with ⌘⏎ from Ask, leaving the agent its conversation', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.until(() => Boolean($('.psb-superego')), "the sidebar's Superego row")
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.superego-agent-modes')), "the agent's composer")
  await ui.type('.dock .composer textarea', 'Write the release notes')
  await ui.key('mod+enter')
  await ui.until(() => Boolean($('.thread__title')) && !$('.superego-agent-modes'), 'the new thread shown')
  const threads = await daemon.call<{ title: string }[]>('thread.list', {})
  expect(threads).toHaveLength(1)
})

it('asks the agent for a briefing from Home, empty or talking, answered in its conversation', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.until(() => Boolean($('.psb-superego')), "the sidebar's Superego row")
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.thread .home')) && Boolean($('.superego-agent-modes .superego-agent-brief')), 'Home, with Give me a briefing')
  expect($('.superego-agent-brief')!.textContent).toBe('Give me a briefing')
  $('.superego-agent-brief')!.click()
  await ui.until(() => $$('.msg--user').some((m) => m.textContent?.includes(BRIEFING_ASK)), "the ask, as the user's")
  await ui.until(() => Boolean($('.thread .home-strip')) || !$('.thread .home'), 'talking now')
  // Still there once talking.
  expect($('.superego-agent-modes .superego-agent-brief')).not.toBeNull()
})

/** A stub external agent kind for UI tests: zero live inference, optional signed-out toggle and menu call counter. */
function fakeVendorUiAgent(
  kind: string,
  title: string,
  profileName: string,
  models: { value: string; label: string; thinking: string[] }[],
  options: { unavailable?: () => string | undefined; onMenu?: () => void } = {},
): DaemonExtension {
  const runner = defineTask({
    name: `${kind}.ui-runner`,
    version: 1,
    initial: (): { phase: 'run' } => ({ phase: 'run' }),
    phases: {
      run: async (_task, runtime, context) => {
        await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'completed', result: {} } }), context)
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
    },
  })
  return defineDaemonExtension({
    name: kind,
    title,
    setup(superego) {
      superego.agentKind({
        name: kind,
        runner,
        menu: async () => {
          options.onMenu?.()
          const unavailable = options.unavailable?.()
          return { title, models, ...(unavailable ? { unavailable } : {}) }
        },
        profile: {
          name: profileName,
          async make() {
            await mkdir(join(superego.dataDir, 'profiles', profileName), { recursive: true })
            await writeFile(
              join(superego.dataDir, 'profiles', profileName, 'profile.ts'),
              `export default { agent: '${kind}' }\n`,
            )
          },
        },
      })
    },
  })
}

it('shows safe Home for Claude Agent default, switches to Antigravity and chosen folder, preserves draft, and starts a visible thread without busy loops', async () => {
  let menuCalls = 0
  const claude = fakeVendorUiAgent('claude-agent', 'Claude Agent', 'claude', [
    { value: 'sonnet', label: 'Sonnet', thinking: ['low', 'high'] },
  ], { onMenu: () => { menuCalls++ } })
  const agy = fakeVendorUiAgent('antigravity-agent', 'Antigravity', 'antigravity', [
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['low', 'high'] },
  ])
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent(), claude, agy] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  const projectA = join(daemon.dataDir, 'project-a')
  const projectB = join(daemon.dataDir, 'project-b')
  await mkdir(projectA, { recursive: true })
  await mkdir(projectB, { recursive: true })
  await daemon.thread(undefined, { title: 'Existing work', cwd: projectA })
  await daemon.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi, listing] })
  await ui.until(() => Boolean($('.psb-superego')), "the sidebar's Superego row")
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.superego-agent-vendor')), 'safe Home vendor bar')

  // Briefing still shows existing threads, without privileged Ask Superego row actions, redundant vendor note, or native modes/briefing/NoModel.
  expect($$('.thread .home-row__title').map((r) => r.textContent)).toEqual(['Existing work'])
  expect($('.thread .home-row__action')).toBeNull()
  expect($('.superego-agent-vendor__note')).toBeNull()
  expect($('.superego-agent-modes')).toBeNull()
  expect($('.superego-agent-brief')).toBeNull()
  expect($('.setup-card')).toBeNull()
  expect($$('[role="progressbar"], [aria-busy="true"]')).toEqual([])

  // Default agent is Claude Agent, folder pre-filled from recent thread.
  expect(prompt()?.placeholder).toBe('Start a Claude Agent thread…')
  const folderInput = $<HTMLInputElement>('.superego-agent-vendor .folder-field input')!
  expect(folderInput.value).toBe(projectA)

  // Type a draft, switch agent to Antigravity and change folder: draft stays intact and nothing is sent automatically.
  await ui.type('.dock .composer textarea', 'Run the dev server')
  const agentSelect = $<HTMLSelectElement>('.superego-agent-vendor__agent')!
  agentSelect.value = 'antigravity-agent'
  agentSelect.dispatchEvent(new Event('change', { bubbles: true }))
  await ui.until(() => prompt()?.placeholder === 'Start an Antigravity thread…', 'switched to Antigravity')
  expect(prompt()?.value).toBe('Run the dev server')
  await ui.type('.superego-agent-vendor .folder-field input', projectB)
  expect(prompt()?.value).toBe('Run the dev server')

  // No busy loops: agent.models menu checks stay bounded.
  const callsBeforeWait = menuCalls
  await new Promise((r) => setTimeout(r, 150))
  expect(menuCalls).toBe(callsBeforeWait)

  // Still only 1 visible thread before explicit submit (never sent automatically).
  expect(await daemon.call<ThreadInfo[]>('thread.list', {})).toHaveLength(1)

  // Explicit submit dispatches thread.start for an ordinary visible Antigravity thread in projectB, leaving hidden Home empty.
  // (happy-dom cannot dynamically import a temp profile.ts; full end-to-end vendor thread start is verified in daemon.test.ts.)
  prompt()!.focus()
  await ui.key('enter')
  await ui.until(async () => (await daemon!.call<ActionLogEntry[]>('action.log', {})).some((e) => e.id === 'thread.start' && (e.params as { cwd?: string })?.cwd === projectB), 'thread.start dispatched for projectB')
  const asked = (await daemon.call<ActionLogEntry[]>('action.log', {})).find((e) => e.id === 'thread.start' && (e.params as { cwd?: string })?.cwd === projectB)!
  expect(asked.params).toMatchObject({ cwd: projectB, model: 'antigravity-agent/gemini-4-neon', prompt: 'Run the dev server' })
  const hidden = (await daemon.call<ThreadInfo[]>('thread.list', { hidden: true })).find((t) => t.owner === 'superego-agent')!
  const hiddenView = await daemon.call<{ value: { entries: unknown[] } }>('thread.watch', { thread: hidden.id })
  expect(hiddenView.value.entries).toEqual([])
})

it("asks Superego from Home once a model is picked for it there, or set in Settings, keeping the draft", async () => {
  const agy = fakeVendorUiAgent('antigravity-agent', 'Antigravity', 'antigravity', [
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['low'] },
  ])
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent(), agy] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  await daemon.call('settings.set', { key: 'agent.model', value: 'antigravity-agent/gemini-4-neon' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.until(() => Boolean($('.psb-superego')), 'Superego row')
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.superego-agent-vendor .model-picker__chip')), 'the models to ask Superego on')
  expect($('.superego-agent-vendor .model-picker__chip')!.textContent).toBe('Ask Superego test on…')
  await ui.type('.dock .composer textarea', 'What is a profile?')

  $('.superego-agent-vendor .model-picker__chip')!.click()
  await ui.until(() => $$('.model-picker__item').length > 0, 'the menu')
  // Superego's models alone: it can't run on Antigravity's.
  expect($$('.model-picker__item').some((o) => o.textContent?.includes('Gemini'))).toBe(false)
  $$('.model-picker__item')[0]!.click()
  await ui.until(() => Boolean($('.superego-agent-modes')) && !$('.superego-agent-vendor'), 'Ask Superego')
  expect(prompt()?.value).toBe('What is a profile?')
  const { value } = await daemon.call<{ value: SettingsSnapshot }>('settings.watch', {})
  expect(value.values).toMatchObject({ 'agent.model': 'antigravity-agent/gemini-4-neon', 'agent.superego': 'faux/faux-1' })
  prompt()!.focus()
  await ui.key('enter')
  await ui.until(() => document.body.textContent!.includes('echo: What is a profile?'), 'its answer')

  // Unset (in Settings), Home is Antigravity's again; set there, Superego's.
  await daemon.call('settings.set', { key: 'agent.superego', value: null })
  await ui.until(() => Boolean($('.superego-agent-vendor')), 'Home on Antigravity')
})

/** A window on Home where Model is Antigravity's (or `model`) and the Superego agent's saved model (`replay/replay`) is gone; `conversation`: its conversation's own is too. */
async function homeOnGoneModel({ conversation = false, model = 'antigravity-agent/gemini-4-neon' } = {}) {
  const agy = fakeVendorUiAgent('antigravity-agent', 'Antigravity', 'antigravity', [
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['low'] },
  ])
  const agent = superegoAgent()
  // At first, one whose thread is made with a model of its own, which nothing does now.
  let earlier = conversation
  const either = defineDaemonExtension({
    ...agent,
    setup(superego) {
      if (!earlier) return agent.setup?.(superego)
      superego.action({ id: 'superego-agent.make', title: 'Make', runs: 'machine', expose: ['ui'], params: obj({}), run: () => superego.threads.start({ cwd: superego.dataDir, hidden: true, model: 'replay/replay' }) })
    },
  })
  daemon = await testDaemon({ model: [], extensions: [either, agy] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  await daemon.call('settings.set', { key: 'agent.superego', value: 'replay/replay' })
  if (conversation) await daemon.call('superego-agent.make', {})
  await daemon.restart({ model: 'echo', whileStopped: () => { earlier = false } })
  await daemon.call('settings.set', { key: 'agent.model', value: model })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.until(() => Boolean($('.psb-superego')), 'Superego row')
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.superego-agent-vendor__status')), 'the model that is gone')
  return { daemon, ui }
}
const pickModel = async (window: TestWindow) => {
  $('.dock .model-picker__chip')!.click()
  await window.until(() => $$('.model-picker__item').length > 0, 'the menu')
  $$('.model-picker__item')[0]!.click()
}

it("is Superego's again once its missing model is replaced on Home, keeping the draft", async () => {
  const { daemon, ui } = await homeOnGoneModel()
  expect($('.superego-agent-vendor__status')!.textContent).toBe("Superego test's model, replay/replay, isn't available here.")
  await ui.type('.dock .composer textarea', 'What is a profile?')
  await pickModel(ui)
  await ui.until(() => Boolean($('.superego-agent-modes')) && !$('.superego-agent-vendor'), 'Ask Superego')
  expect(prompt()?.value).toBe('What is a profile?')
  prompt()!.focus()
  await ui.key('enter')
  await ui.until(() => document.body.textContent!.includes('echo: What is a profile?'), 'its answer')
  expect((await daemon.call<ThreadInfo[]>('thread.list', { hidden: true }))[0]).toMatchObject({ model: 'faux-1', modelFrom: 'extension' })
})

it("is Superego's again once its missing model, or the machine's Model, is changed in Settings", async () => {
  const { daemon, ui } = await homeOnGoneModel()
  await daemon.call('settings.set', { key: 'agent.superego', value: 'faux/faux-1' })
  await ui.until(() => Boolean($('.superego-agent-modes')), 'Ask Superego, its own model replaced')
  await daemon.call('settings.set', { key: 'agent.superego', value: null })
  await ui.until(() => Boolean($('.superego-agent-vendor')), 'Home on Antigravity')
  expect($('.superego-agent-vendor__status')).toBeNull()
  await daemon.call('settings.set', { key: 'agent.model', value: 'faux/faux-1' })
  await ui.until(() => Boolean($('.superego-agent-modes')), "Ask Superego, on the machine's Model")
})

it("names a missing model of the conversation's own, never runs another for it unasked, and replaces it on Home", async () => {
  const { daemon, ui } = await homeOnGoneModel({ conversation: true })
  const home = (await daemon.call<ThreadInfo[]>('thread.list', { hidden: true }))[0]!
  expect(home.chosen).toEqual({ model: 'replay/replay' })
  // The setting's doesn't stand in for the conversation's own: Home says why it's still not Superego's.
  await daemon.call('settings.set', { key: 'agent.superego', value: 'faux/faux-1' })
  await ui.until(() => $('.superego-agent-vendor__status')?.textContent === "This conversation's model, replay/replay, isn't available here.", 'whose model is gone')
  await expect(daemon.call('thread.send', { thread: home.id, text: 'hello' })).rejects.toMatchObject({ kind: 'model_unavailable' })
  // Only let go of: an extension's thread is given no other.
  await expect(daemon.call('thread.setModel', { thread: home.id, model: 'faux/faux-1' })).rejects.toMatchObject({ kind: 'invalid' })

  await pickModel(ui)
  await ui.until(() => Boolean($('.superego-agent-modes')), 'Ask Superego')
  const now = (await daemon.call<ThreadInfo[]>('thread.list', { hidden: true }))[0]!
  expect(now).toMatchObject({ id: home.id, model: 'faux-1', modelFrom: 'extension' })
  expect(now.chosen).toBeUndefined()
})

it.each([
  [false, "Superego test's model, replay/replay, isn't available here"],
  [true, "This conversation's model, replay/replay, isn't available here"],
])("asks Superego nothing on the machine's own Model while the one it was given is gone, until one's picked on Home (the conversation's: %s)", async (conversation, gone) => {
  const { daemon, ui } = await homeOnGoneModel({ conversation, model: 'faux/faux-1' })
  expect($('.superego-agent-vendor__status')!.textContent).toBe(`${gone}.`)
  expect($('.superego-agent-brief')).toBeNull()
  await ui.type('.dock .composer textarea', 'What is a profile?')
  expect($<HTMLButtonElement>('.dock .composer__send')?.disabled).toBe(true)
  await ui.key('enter')
  expect(prompt()?.value).toBe('What is a profile?')
  const [home] = await daemon.call<ThreadInfo[]>('thread.list', { hidden: true })
  await expect(daemon.call('thread.send', { thread: home!.id, text: 'What is a profile?' })).rejects.toMatchObject({ kind: 'model_unavailable', message: gone })
  expect(await daemon.transcript(home!.id)).not.toContain('What is a profile?')
  await pickModel(ui)
  await ui.until(() => Boolean($('.superego-agent-brief')) && !$('.superego-agent-vendor__status'), 'Ask Superego')
  prompt()!.focus()
  await ui.key('enter')
  await ui.until(() => document.body.textContent!.includes('echo: What is a profile?'), 'its answer')
})

it('checks its models once as it opens, and once for each change of them', async () => {
  const homeThread = testThread({ id: 'home-once', title: 'Superego test', hidden: true, owner: 'superego-agent', facts: { 'superego-agent': true }, cwd: '/tmp/work' })
  let checks = 0
  const machine = fakeMachine({
    id: 'local', features: [...FEATURES, 'ext:superego-agent'], threads: [homeThread], values: { [MODELS]: '["a",null]' },
    methods: {
      'thread.watch': () => ({ sub: 'sub-home-once', value: { entries: [], docs: {}, status: { state: 'idle' } } }),
      'unwatch': () => ({}),
      'agent.models': () => {
        checks++
        return { models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: [] }], agents: [], default: { model: 'anthropic/claude-sonnet-4', thinking: null } } satisfies ModelCatalog
      },
    },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [agentUi], select: { thread: homeThread.id } })
  await ui.until(() => Boolean($('.superego-agent-modes')), 'Ask Superego')
  await ui.settle()
  expect(checks).toBe(1)
  machine.setValue(MODELS, '["b",null]')
  await ui.until(() => checks > 1 && Boolean($('.superego-agent-modes')), 'checked again')
  await ui.settle()
  expect(checks).toBe(2)
})

it("says on Home when a model picked for the conversation couldn't be set, with its own gone", async () => {
  const homeThread = testThread({ id: 'home-gone', title: 'Superego test', hidden: true, owner: 'superego-agent', facts: { 'superego-agent': true }, cwd: '/tmp/work', chosen: { model: 'gone/model' } })
  const catalog: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: [] }],
    agents: [{ kind: 'claude-agent', title: 'Claude Agent', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: [] }] }],
    default: { model: 'claude-agent/sonnet', thinking: null },
  }
  const machine = fakeMachine({
    id: 'local', features: [...FEATURES, 'ext:superego-agent'], threads: [homeThread],
    methods: {
      'thread.watch': () => ({ sub: 'sub-home-gone', value: { entries: [], docs: {}, status: { state: 'idle' } } }),
      'unwatch': () => ({}),
      'agent.models': () => catalog,
      'settings.set': () => null,
      'thread.setModel': () => { throw new Error('This thread is working') },
    },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [agentUi], select: { thread: homeThread.id } })
  await ui.until(() => Boolean($('.superego-agent-vendor__status')), 'Home on Claude Agent')
  await pickModel(ui)
  await ui.until(() => Boolean($('.superego-agent-modes__failed')), 'why it was not set')
  expect($('.superego-agent-modes__failed')!.textContent).toBe("Couldn't set Superego test's model: This thread is working")
  expect($('.superego-agent-modes')).toBeNull()
})

it('uses Antigravity default in safe Home and updates Setup welcome copy', async () => {
  const agy = fakeVendorUiAgent('antigravity-agent', 'Antigravity', 'antigravity', [
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['low'] },
  ])
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent(), agy] })
  await daemon.call('settings.set', { key: 'agent.model', value: 'antigravity-agent/gemini-4-neon' })

  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.registry.router.dispatch('app.setup')
  await ui.until(() => Boolean($('.superego-agent__welcome')), 'welcome in setup')
  await ui.until(() => $('.superego-agent__welcome p')?.textContent?.includes('Home shows what needs your attention') === true, 'subscription Home welcome copy')
  $$('.superego-agent__welcome button').find((b) => b.textContent === 'Open Home')!.click()
  await ui.until(() => Boolean($('.superego-agent-vendor')), 'safe Home opened from setup')
  expect($('.superego-agent-vendor__agent-label')?.textContent).toBe('Antigravity')
  expect(prompt()?.placeholder).toBe('Start an Antigravity thread…')
})

it('handles signed-out vendor agent without claiming no model, preserves draft, and recovers on Check again', async () => {
  let unavailable: string | undefined = 'Sign in to Claude Code'
  const claude = fakeVendorUiAgent('claude-agent', 'Claude Agent', 'claude', [
    { value: 'sonnet', label: 'Sonnet', thinking: [] },
  ], { unavailable: () => unavailable })
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent(), claude] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  await daemon.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.until(() => Boolean($('.psb-superego')), 'Superego row')
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.superego-agent-vendor__status')), 'signed-out notice')

  expect($('.superego-agent-vendor__status')?.textContent).toContain('Sign in to Claude Code')
  expect($('.setup-card')).toBeNull()
  expect(document.body.textContent).not.toContain('No model is set up')

  // Typing a draft while signed out keeps it intact; Enter does not send or clear it.
  await ui.type('.dock .composer textarea', 'Check the tests')
  const sendBtn = $<HTMLButtonElement>('.dock .composer__send')
  expect(sendBtn?.disabled).toBe(true)
  await ui.key('enter')
  expect(prompt()?.value).toBe('Check the tests')
  expect(await daemon.call<ThreadInfo[]>('thread.list', {})).toEqual([])

  // Sign in and click Check again: notice clears, draft stays intact (not sent automatically).
  unavailable = undefined
  $$('.superego-agent-vendor__status button').find((b) => b.textContent === 'Check again')!.click()
  await ui.until(() => !$('.superego-agent-vendor__status') && prompt()?.placeholder === 'Start a Claude Agent thread…', 'recovered after sign-in')
  expect(prompt()?.value).toBe('Check the tests')
  expect(await daemon.call<ThreadInfo[]>('thread.list', {})).toEqual([])

  // Now submitting dispatches thread.start for an ordinary visible Claude Agent thread.
  await ui.key('enter')
  await ui.until(async () => (await daemon!.call<ActionLogEntry[]>('action.log', {})).some((e) => e.id === 'thread.start'), 'thread.start dispatched after recovery')
  const asked = (await daemon.call<ActionLogEntry[]>('action.log', {})).find((e) => e.id === 'thread.start')!
  expect(asked.params).toMatchObject({ model: 'claude-agent/sonnet', prompt: 'Check the tests' })
})

it('preserves unsent draft and shows clean error when starting a thread from safe Home fails', async () => {
  const claude = fakeVendorUiAgent('claude-agent', 'Claude Agent', 'claude', [
    { value: 'sonnet', label: 'Sonnet', thinking: [] },
  ])
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent(), claude] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  await daemon.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.until(() => Boolean($('.psb-superego')), 'Superego row')
  $('.psb-superego')!.click()
  await ui.until(() => Boolean($('.superego-agent-vendor')), 'safe Home')

  const missingDir = join(daemon.dataDir, 'does-not-exist')
  await ui.type('.superego-agent-vendor .folder-field input', missingDir)
  await ui.type('.dock .composer textarea', 'Fix the build')
  await ui.key('enter')

  await ui.until(() => Boolean($('.dock .composer__error')), 'start error shown')
  expect($('.dock .composer__error')?.textContent).toContain('No folder')
  expect($('.setup-card')).toBeNull()
  // Unsent draft is preserved.
  expect(prompt()?.value).toBe('Fix the build')
  expect(await daemon.call<ThreadInfo[]>('thread.list', {})).toEqual([])
})

it('fails closed in Home while agent.models is loading, errored, or stale, preserves drafts, blocks keyboard sends, and makes zero native calls on configured native + external default', async () => {
  localStorage.clear()
  const homeThread = testThread({
    id: 'home-1',
    title: 'Superego test',
    hidden: true,
    owner: 'superego-agent',
    facts: { 'superego-agent': true },
    cwd: '/tmp/work',
  })
  const workThread = testThread({ id: 'work-1', title: 'Existing work', cwd: '/tmp/work' })
  const vendorDefaultWithNative: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: ['low', 'high'] }],
    agents: [{
      kind: 'claude-agent',
      title: 'Claude Agent',
      profile: 'claude',
      models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'high'] }],
    }],
    default: { model: 'claude-agent/sonnet', thinking: 'high' },
  }
  const staleNativeOnly: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: ['low', 'high'] }],
    agents: [],
    default: { model: 'anthropic/claude-sonnet-4', thinking: 'high' },
  }

  const nativeCalls: string[] = []
  const started: Record<string, unknown>[] = []
  const pending: { resolve(c: ModelCatalog): void; reject(e: Error): void }[] = []

  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES, 'ext:superego-agent'],
    threads: [workThread, homeThread],
    methods: {
      'thread.watch': () => ({ sub: 'sub-home-1', value: { entries: [], docs: {}, status: { state: 'idle' } } }),
      'unwatch': () => ({}),
      'superego-agent.ask': (params: { prompt?: string }) => {
        if (params?.prompt) nativeCalls.push(`superego-agent.ask:${params.prompt}`)
        return homeThread
      },
      'thread.send': (params: Record<string, unknown>) => {
        nativeCalls.push(`thread.send:${JSON.stringify(params)}`)
        return {}
      },
      'thread.start': (params: Record<string, unknown>) => {
        started.push(params)
        return testThread({ id: 'started-vendor-1', cwd: '/tmp/work' })
      },
      'agent.models': () => new Promise<ModelCatalog>((resolve, reject) => {
        pending.push({ resolve, reject })
      }),
    },
  })

  ui = await mountUi({ window: true, machines: [machine], extensions: [agentUi, listing], select: { thread: homeThread.id } })
  await ui.until(() => Boolean($('.superego-agent-status')), 'loading status shown')
  expect(pending).toHaveLength(1)

  // Loading: fail closed — no NativeModes, no briefing button, no HomeBriefing row Ask action, Send disabled.
  expect($('.superego-agent-status')?.textContent).toContain('Checking available agents')
  expect($('.superego-agent-modes')).toBeNull()
  expect($('.superego-agent-brief')).toBeNull()
  expect($$('.thread .home-row__title').map((r) => r.textContent)).toContain('Existing work')
  expect($('.thread .home-row__action')).toBeNull()

  await ui.type('.dock .composer textarea', 'Keep my draft safe')
  expect($<HTMLButtonElement>('.dock .composer__send')?.disabled).toBe(true)
  await ui.key('enter')
  await ui.key('ctrl+enter')
  await ui.key('mod+enter')
  expect(prompt()?.value).toBe('Keep my draft safe')
  expect(nativeCalls).toEqual([])
  expect(started).toEqual([])

  // Error: still fail closed, error + Try again shown, draft preserved, keyboard sends still blocked.
  pending[0]!.reject(new Error('Catalog timed out'))
  await ui.until(() => Boolean($('.superego-agent-status--error')), 'error status shown')
  expect($('.superego-agent-status--error')?.textContent).toContain('Catalog timed out')
  expect($('.superego-agent-modes')).toBeNull()
  expect($('.superego-agent-brief')).toBeNull()
  expect($('.thread .home-row__action')).toBeNull()
  expect($<HTMLButtonElement>('.dock .composer__send')?.disabled).toBe(true)
  await ui.key('enter')
  await ui.key('ctrl+enter')
  await ui.key('mod+enter')
  expect(prompt()?.value).toBe('Keep my draft safe')
  expect(nativeCalls).toEqual([])
  expect(started).toEqual([])

  // Retry: starts call #2; switch away and back while call #2 is still in flight so a newer Home check starts,
  // resolve the newer check with vendor-default + native, then resolve stale call #2 with native-only and prove it is ignored.
  const beforeRetry = pending.length
  $$('.superego-agent-status--error button').find((b) => b.textContent === 'Try again')!.click()
  await ui.until(() => pending.length > beforeRetry && Boolean($('.superego-agent-status')) && !$('.superego-agent-status--error'), 'retry loading')
  const staleCall = pending.at(-1)!
  expect(prompt()?.value).toBe('Keep my draft safe')

  await ui.select({ thread: workThread.id })
  await ui.until(() => $('.thread__title')?.textContent === 'Existing work', 'switched away')
  const beforeReopen = pending.length
  await ui.select({ thread: homeThread.id })
  await ui.until(() => pending.length > beforeReopen && Boolean($('.superego-agent-status')), 'fresh check on re-open')
  const latestCall = pending.at(-1)!

  // Resolve latest check with native + external default -> VendorStart.
  latestCall.resolve(vendorDefaultWithNative)
  await ui.until(() => Boolean($('.superego-agent-vendor')), 'VendorStart rendered')
  expect($('.superego-agent-modes')).toBeNull()
  expect($('.thread .home-row__action')).toBeNull()
  expect(prompt()?.value).toBe('Keep my draft safe')

  // Now resolve the earlier stale call with native-only: MUST be ignored (no flip to NativeModes, no Ask actions).
  staleCall.resolve(staleNativeOnly)
  await new Promise((r) => setTimeout(r, 40))
  expect($('.superego-agent-vendor')).not.toBeNull()
  expect($('.superego-agent-modes')).toBeNull()
  expect($('.thread .home-row__action')).toBeNull()
  expect(nativeCalls).toEqual([])

  // Explicit submit starts a regular Claude Agent thread, still with zero native calls.
  prompt()!.focus()
  await ui.key('enter')
  await ui.until(() => started.length === 1, 'vendor thread started')
  expect(started[0]).toMatchObject({ model: 'claude-agent/sonnet', prompt: 'Keep my draft safe' })
  expect(nativeCalls).toEqual([])
})

it("doesn't offer a model to ask Superego on where the machine's Superego is too old to keep one", async () => {
  const homeThread = testThread({ id: 'home-old', title: 'Superego test', hidden: true, owner: 'superego-agent', facts: { 'superego-agent': true }, cwd: '/tmp/work' })
  const catalog: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: [] }],
    agents: [{ kind: 'claude-agent', title: 'Claude Agent', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: [] }] }],
    default: { model: 'claude-agent/sonnet', thinking: null },
  }
  const home = async (features: string[]) => {
    const machine = fakeMachine({
      id: 'local', features: [...features, 'ext:superego-agent'], threads: [homeThread],
      methods: {
        'thread.watch': () => ({ sub: 'sub-home-old', value: { entries: [], docs: {}, status: { state: 'idle' } } }),
        'unwatch': () => ({}),
        'agent.models': () => catalog,
      },
    })
    ui = await mountUi({ window: true, machines: [machine], extensions: [agentUi], select: { thread: homeThread.id } })
    await ui.until(() => Boolean($('.superego-agent-vendor')), 'Home on Claude Agent')
    const offered = Boolean($('.superego-agent-vendor .model-picker__chip'))
    // Starting threads works either way.
    expect(prompt()?.placeholder).toBe('Start a Claude Agent thread…')
    await ui.unmount()
    ui = undefined
    return offered
  }
  expect(await home(FEATURES.filter((f) => f !== 'superego-agent-model'))).toBe(false)
  expect(await home([...FEATURES])).toBe(true)
})

it('recovers to native Home after a transient agent.models failure while preserving the draft', async () => {
  localStorage.clear()
  const homeThread = testThread({
    id: 'home-native',
    title: 'Superego test',
    hidden: true,
    owner: 'superego-agent',
    facts: { 'superego-agent': true },
    cwd: '/tmp/work',
  })
  const workThread = testThread({ id: 'work-native', title: 'Existing work', cwd: '/tmp/work' })
  let calls = 0
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES, 'ext:superego-agent'],
    threads: [workThread, homeThread],
    methods: {
      'thread.watch': () => ({ sub: 'sub-home-native', value: { entries: [], docs: {}, status: { state: 'idle' } } }),
      'unwatch': () => ({}),
      'superego-agent.ask': () => homeThread,
      'agent.models': () => {
        calls++
        if (calls === 1) return Promise.reject(new Error('Daemon starting'))
        return {
          models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: ['low', 'high'] }],
          agents: [],
          default: { model: 'anthropic/claude-sonnet-4', thinking: 'high' },
        } satisfies ModelCatalog
      },
    },
  })

  ui = await mountUi({ window: true, machines: [machine], extensions: [agentUi, listing], select: { thread: homeThread.id } })
  await ui.until(() => Boolean($('.superego-agent-status--error')), 'initial error shown')
  await ui.type('.dock .composer textarea', 'Ask native Home')
  expect($('.thread .home-row__action')).toBeNull()

  $$('.superego-agent-status--error button').find((b) => b.textContent === 'Try again')!.click()
  await ui.until(() => Boolean($('.superego-agent-modes')) && Boolean($('.thread .home-row__action')), 'native Home restored')
  expect(prompt()?.value).toBe('Ask native Home')
})

it('opens a pane diagnosis as an editable ask, keeping the existing draft', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [superegoAgent()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  const other = await daemon.thread(undefined, { title: 'Missing board' })
  await daemon.call('pane.open', { thread: other.id, kind: 'board' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [agentUi] })
  await ui.dispatch('superego-agent.open')
  await ui.until(() => Boolean($('.superego-agent-modes')), 'Ask Superego')
  await ui.type('.dock .composer textarea', 'My draft')
  await ui.select({ thread: other.id })
  const diagnose = () => $$('.missing-pane button').find(b => b.textContent?.startsWith('Diagnose with'))
  await ui.until(() => !!diagnose(), 'diagnostic action')
  diagnose()!.click()
  await ui.until(() => !!prompt()?.value.includes('Diagnose this pane'), 'drafted request')
  expect(prompt()?.value).toMatch(/^My draft\n\nDiagnose/)
  expect(prompt()?.value).toContain(`"thread": "${other.id}"`)
  expect(prompt()?.value).toContain('"pane": "board"')
  expect(prompt()?.value).toContain('"rendererApi"')
  expect(JSON.stringify(ui.registry.router.router.log())).not.toContain('Diagnose this pane')
})
