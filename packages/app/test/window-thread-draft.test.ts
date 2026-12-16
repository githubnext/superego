// @vitest-environment happy-dom
// A draft (a thread not started yet) drawn whole over a real daemon: the profile, model and thinking it starts with,
// as chips beside Attach, starting from the draft's own; picked anew, kept with the draft as what's typed is, and sent
// as it starts. A lead draft overtaken by a lead offers it instead; one whose thread isn't listed yet stays, starting;
// its files are kept with it. Its machine, first beside Attach: in a project, those with a folder of it (out of reach
// greyed); picked, it moves there, into the project's folder, with what's typed and attached.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { AssistantEntry, defineTask, type EntryId } from '@earendil-works/pi-durable'
import { FEATURES, type ActionLogEntry, type ModelCatalog, type Project, type ThreadInfo } from '@superegotools/protocol'
import { defineDaemonExtension } from '../../daemon/src/index.ts'
import { fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** A chip's words, by its name. */
const chip = (label: string) => $(`.thread-draft .dock__footer [aria-label="${label}"]`)?.textContent

let dir: string | undefined
let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await daemon?.close()
  daemon = undefined
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** Pick the row of the open menu that starts with `text`. */
async function pick(text: string) {
  await ui!.until(() => $$('.superego-menu [role^="menuitem"]').some((row) => row.textContent?.startsWith(text)), `${text} in the menu`)
  $$('.superego-menu [role^="menuitem"]').find((row) => row.textContent?.startsWith(text))!.setAttribute('data-picked', '')
  await ui!.window!.click('.superego-menu [data-picked]')
  await ui!.until(() => !$('.superego-menu'), 'the menu closed')
}

it("starts from the draft's own profile, model and thinking, keeps what's picked with it, and starts with that", async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-draft-'))
  const site = join(dir, 'site')
  await mkdir(site)
  daemon = await testDaemon({ model: 'echo', profile: { 'profile.ts': 'export default {}' }, profileName: 'mine' })
  // Another of the user's profiles; and a model that thinks.
  await mkdir(join(dirname(daemon.profileDir!), 'reviewer'))
  await writeFile(join(dirname(daemon.profileDir!), 'reviewer', 'profile.ts'), 'export default {}')
  await writeFile(join(daemon.dataDir, 'models.json'), JSON.stringify({ providers: { mock: { name: 'Mock', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'plain' }, { id: 'deep', name: 'Deep', reasoning: true }] } } }))
  const until = async (check: () => Promise<boolean>) => { for (let i = 0; i < 200 && !await check(); i++) await new Promise((r) => setTimeout(r, 25)) }
  await until(async () => (await daemon!.call<ModelCatalog>('agent.models', {})).models.some((m) => m.value === 'mock/deep'))

  ui = await mountUi({ window: true, machines: [daemon] })
  const draft = { machine: 'local', cwd: site, profile: 'mine', model: 'mock/deep', thinking: 'high', title: 'Pricing page', heading: 'Lead Pricing page' }
  await ui.registry.router.dispatch('thread.draft', draft)
  await ui.until(() => chip('Profile') === 'mine' && chip('Model') === 'Deep' && chip('Thinking') === 'high thinking', "the draft's own")
  expect($('.thread-draft__title')?.textContent).toBe('Lead Pricing page')
  // Beside Attach, in that order.
  expect($$('.thread-draft .dock__footer > button').map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual(['Attach', 'Profile', 'Model', 'Thinking'])

  // Another profile: run as it, it's a thread like any other, headed with its title.
  await ui.window!.click('.thread-draft [aria-label="Profile"]')
  await ui.until(() => Boolean($('.profile-menu')), 'the profiles')
  expect($('.profile-menu .superego-menu__label')?.textContent).toBe('Run this thread as')
  // Its own checked; none last, apart.
  expect($$('.profile-menu [role="menuitemradio"]').map((row) => `${row.querySelector('.superego-menu__text')!.textContent}${row.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`))
    .toEqual(['mine ✓', 'reviewer', "leadSuperego test's own", 'No profile'])
  await pick('reviewer')
  await ui.until(() => chip('Profile') === 'reviewer', 'reviewer picked')
  expect($('.thread-draft__title')?.textContent).toBe('Pricing page')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.placeholder).toBe('Message reviewer…')
  await ui.window!.click('.thread-draft [aria-label="Thinking"]')
  await pick('low')
  await ui.until(() => chip('Thinking') === 'low thinking', 'low picked')
  await ui.type('.thread-draft textarea', 'Review the pricing copy')

  // Away and back: the same draft, as it was left (what's typed and what's picked).
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: site, title: 'Something else' })
  await ui.until(() => $('.thread-draft__title')?.textContent === 'Something else', 'another draft')
  await ui.until(() => chip('Profile') === 'mine' || chip('Profile') === 'No profile', "the other's own")
  await ui.registry.router.dispatch('thread.draft', draft)
  await ui.until(() => chip('Profile') === 'reviewer' && chip('Thinking') === 'low thinking', 'the picks kept')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe('Review the pricing copy')

  // Started with what's picked.
  await ui.key('enter')
  const started = async () => (await daemon!.call<ActionLogEntry[]>('action.log', {})).find((e) => e.id === 'thread.start')
  await ui.until(async () => Boolean(await started()), 'started')
  expect((await started())!.params).toMatchObject({ cwd: site, title: 'Pricing page', profile: 'reviewer', model: 'mock/deep', thinking: 'low', prompt: 'Review the pricing copy' })
})

/** A machine of make-believe with Site, its lead there named or not, and a thread start that's never listed. */
const site = (lead?: string) => fakeMachine({
  threads: lead ? [testThread({ id: lead, title: 'Lead Site', cwd: '/dev/site', project: { root: '/dev/site', name: 'Site', id: 'site' }, profile: null })] : [],
  features: [...FEATURES],
  values: { projects: [{ id: 'site', name: 'Site', settings: {}, paths: ['/dev/site'], conversationProfile: 'lead', createdAt: 1, updatedAt: 1, ...(lead ? { conversations: { 'local-daemon': lead } } : {}) }] as never },
  methods: { 'thread.start': () => testThread({ id: 'unlisted', cwd: '/dev/site' }) },
})
const leadDraft = { machine: 'local', cwd: '/dev/site', profile: 'lead', title: 'Site', conversation: true }

it('offers the lead a lead draft was overtaken by, instead of starting a second one', async () => {
  ui = await mountUi({ window: true, machines: [site('site-lead')] })
  await ui.registry.router.dispatch('thread.draft', leadDraft)
  await ui.until(() => Boolean($('.thread-draft__since')), 'the lead it has')
  expect($('.thread-draft__since')?.textContent).toBe("Site's conversation on local has started")
  expect($('.thread-draft textarea')).toBeNull()
  await ui.window!.click('Open')
  await ui.until(() => !$('.thread-draft') && $<HTMLElement>('.app__titlebar .thread__title')?.dataset.title === 'Lead Site', 'the lead')
})

it("starts a draft that isn't the project's conversation, though the project has one: another profile, or not its conversation's", async () => {
  ui = await mountUi({ window: true, machines: [site('site-lead')] })
  const { conversation: _, ...plain } = leadDraft
  for (const draft of [{ ...leadDraft, profile: 'reviewer' }, plain, { machine: 'local', cwd: '/dev/site' }]) {
    await ui.registry.router.dispatch('thread.draft', draft)
    await ui.until(() => Boolean($('.thread-draft textarea')), 'a draft to start')
    expect($('.thread-draft__since')).toBeNull()
  }
})

it('keeps the draft starting while its thread is not listed, and keeps its files with it', async () => {
  localStorage.clear()
  ui = await mountUi({ window: true, machines: [site()] })
  await ui.registry.router.dispatch('thread.draft', leadDraft)
  await ui.until(() => Boolean($('.thread-draft textarea')), 'the composer')
  // A file attached: kept with the draft, away and back.
  const picker = $<HTMLInputElement>('.thread-draft input[type=file]')!
  const view = picker.ownerDocument.defaultView as unknown as typeof globalThis
  Object.defineProperty(picker, 'files', { configurable: true, value: [new view.File(['a note'], 'note.txt', { type: 'text/plain' })] })
  picker.dispatchEvent(new view.Event('change', { bubbles: true }))
  await ui.until(() => $('.thread-draft .attachment__name')?.textContent === 'note.txt', 'the file attached')
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: '/dev/site', title: 'Something else' })
  await ui.until(() => $('.thread-draft__title')?.textContent === 'Something else', 'another draft')
  expect($('.thread-draft .attachment__name')).toBeNull()
  await ui.registry.router.dispatch('thread.draft', leadDraft)
  await ui.until(() => $('.thread-draft .attachment__name')?.textContent === 'note.txt', 'the file kept')

  // Sent, its thread not listed: the draft stays, starting, never an empty main area.
  await ui.type('.thread-draft textarea', 'Go')
  await ui.key('enter')
  await ui.until(() => $('.thread-draft__starting')?.textContent === 'Starting…', 'starting')
  await new Promise((r) => setTimeout(r, 2500))
  expect($('.thread-draft')).not.toBeNull()
  expect($('.app__main .app__empty')).toBeNull()
})

it('starts with Send, as with ⏎: off while there is nothing to send and while it starts', async () => {
  localStorage.clear()
  ui = await mountUi({ window: true, machines: [site()] })
  await ui.registry.router.dispatch('thread.draft', leadDraft)
  await ui.until(() => Boolean($('.thread-draft textarea')), 'the composer')
  const send = () => $<HTMLButtonElement>('.thread-draft .composer .composer__send')
  expect(send()?.getAttribute('aria-label')).toBe('Send')
  expect(send()!.disabled).toBe(true)
  await ui.type('.thread-draft textarea', '   ')
  expect(send()!.disabled).toBe(true)
  await ui.type('.thread-draft textarea', 'Go')
  await ui.until(() => !send()!.disabled, 'Send lit')
  await ui.window!.click('.thread-draft .composer__send')
  await ui.until(() => $('.thread-draft__starting')?.textContent === 'Starting…', 'starting')
  expect(send()!.disabled).toBe(true)
})

/** Site on a machine, in `root` there, its lead there named or not; the machine's own model and profile. */
function siteOn(id: string, root: string, { lead, model = `${id}-model` }: { lead?: string; model?: string } = {}) {
  const project: Project = { id: 'site', name: 'Site', settings: {}, paths: [root], conversationProfile: 'lead', createdAt: 1, updatedAt: 1, ...(lead ? { conversations: { [`${id}-daemon`]: lead } } : {}) }
  const threads: ThreadInfo[] = lead ? [testThread({ id: lead, title: 'Lead Site', cwd: root, project: { root, name: 'Site', id: 'site' }, profile: null })] : []
  const catalog: ModelCatalog = { models: [{ value: `mock/${model}`, label: model, group: 'Mock', thinking: [] }], default: { model: `mock/${model}`, thinking: null } }
  return fakeMachine({
    id, threads, features: [...FEATURES], values: { projects: [project] as never },
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [{ name: 'lead', scope: 'app', dir: '', allowed: true }, { name: `${id}-own`, scope: 'user', dir: '', allowed: true }],
      'profile.default': ({ cwd }: { cwd?: string }) => ({ root: cwd ?? '', from: 'none', fallback: { from: 'none' } }),
      'thread.start': () => testThread({ id: `${id}-started`, cwd: root }),
    },
  })
}
it("names the project in its conversation's draft, with no profile chip; another draft there names its profile", async () => {
  localStorage.clear()
  ui = await mountUi({ window: true, machines: [siteOn('local', '/dev/site')] })
  await ui.registry.router.dispatch('thread.draft', leadDraft)
  await ui.until(() => Boolean(chip('Model')), 'its chips')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.placeholder).toBe('Message Site…')
  expect(chip('Profile')).toBeUndefined()
  const { conversation: _, ...plain } = leadDraft
  await ui.registry.router.dispatch('thread.draft', plain)
  await ui.until(() => chip('Profile') === 'lead', 'its profile')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.placeholder).toBe('Message lead…')
})

/** The machine menu's rows: each machine, "offline" where it's out of reach, ✓ where the draft is. */
const machineRows = () => $$('.machine-menu [role="menuitemradio"]').map((row) =>
  `${row.querySelector('.superego-menu__text')!.textContent}${row.hasAttribute('data-disabled') ? ' (offline)' : ''}${row.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`)

it("lists the machines with a folder of the draft's project, and moves it to another with what's typed and attached", async () => {
  localStorage.clear()
  // gone: a machine with a folder of Site too, heard before this window loaded, out of reach now.
  const gone = siteOn('gone', '/gone/site')
  const heard = { gone: { machine: { id: 'gone-daemon', hostname: 'gone' }, projects: [{ id: 'site', name: 'Site', settings: {}, paths: ['/gone/site'], createdAt: 1, updatedAt: 1 }], threads: [] } }
  const spy = vi.spyOn(localStorage, 'clear').mockImplementation(() => {
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key)
    localStorage.setItem('superego.machines.heard', JSON.stringify(heard))
  })
  try {
    ui = await mountUi({ window: true, machines: [siteOn('local', '/dev/site'), siteOn('box', '/box/site'), fakeMachine({ id: 'elsewhere', features: [...FEATURES] }), { ...gone, entry: { ...gone.entry, state: 'disconnected' } }] })
  } finally {
    spy.mockRestore()
  }
  // A draft in the project that isn't its conversation, to show its profile chip too.
  const { conversation: _, ...plain } = leadDraft
  await ui.registry.router.dispatch('thread.draft', { ...plain, heading: 'Lead Site', note: "box's lead: “Old”" })
  await ui.until(() => chip('Model') === 'local-model' && chip('Machine') === 'local', "local's")
  expect($('.thread-draft__title')?.textContent).toBe('Lead Site')
  // First beside Attach, before the profile, model and thinking.
  expect($$('.thread-draft .dock__footer > button').map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual(['Attach', 'Machine', 'Profile', 'Model'])

  // Those with a folder of Site, gone greyed; not elsewhere, which has none.
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await ui.until(() => Boolean($('.machine-menu')), 'the machines')
  expect($('.machine-menu .superego-menu__label')?.textContent).toBe('Start on')
  expect(machineRows()).toEqual(['local ✓', 'box', 'gone (offline)'])

  // Typed and attached, then moved to box.
  await ui.key('escape')
  await ui.until(() => !$('.machine-menu'), 'the menu shut')
  const picker = $<HTMLInputElement>('.thread-draft input[type=file]')!
  const view = picker.ownerDocument.defaultView as unknown as typeof globalThis
  Object.defineProperty(picker, 'files', { configurable: true, value: [new view.File(['a note'], 'note.txt', { type: 'text/plain' })] })
  picker.dispatchEvent(new view.Event('change', { bubbles: true }))
  await ui.until(() => $('.thread-draft .attachment__name')?.textContent === 'note.txt', 'the file attached')
  await ui.type('.thread-draft textarea', 'Plan the release')
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await pick('box')

  // On box, in Site's folder there, with box's models and profiles; the note, of where it was, gone.
  await ui.until(() => chip('Machine') === 'box' && chip('Model') === 'box-model', "box's")
  expect($('.thread-draft__title')?.textContent).toBe('Lead Site on box')
  expect($('.thread-draft__where')?.textContent).toBe('/box/site')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe('Plan the release')
  expect($('.thread-draft .attachment__name')?.textContent).toBe('note.txt')
  await ui.window!.click('.thread-draft [aria-label="Profile"]')
  await ui.until(() => Boolean($('.profile-menu')), 'the profiles')
  expect($$('.profile-menu [role="menuitemradio"] .profile-menu__name').map((el) => el.textContent)).toEqual(['lead', 'box-own'])
  await ui.key('escape')
  await ui.until(() => !$('.profile-menu'), 'the menu shut')

  // Back on local, what's typed comes along.
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await pick('local')
  await ui.until(() => chip('Machine') === 'local' && chip('Model') === 'local-model', 'local again')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe('Plan the release')

  // Started on box, there.
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await pick('box')
  await ui.until(() => chip('Machine') === 'box', 'box again')
  ;(ui.machines.find((m) => m.id === 'box') as ReturnType<typeof fakeMachine>).calls.length = 0
  await ui.key('enter')
  const box = ui.machines.find((m) => m.id === 'box') as ReturnType<typeof fakeMachine>
  await ui.until(() => box.calls.some((c) => c.method === 'action.run' && c.params.id === 'thread.start'), 'started on box')
  expect(box.calls.find((c) => c.params?.id === 'thread.start')!.params.params).toMatchObject({ cwd: '/box/site', profile: 'lead', prompt: 'Plan the release' })
})

it('says a lead draft moved to a machine with a lead has one there, and moves back', async () => {
  localStorage.clear()
  ui = await mountUi({ window: true, machines: [siteOn('local', '/dev/site'), siteOn('box', '/box/site', { lead: 'box-lead' })] })
  await ui.registry.router.dispatch('thread.draft', leadDraft)
  await ui.until(() => chip('Machine') === 'local', 'the draft')
  await ui.type('.thread-draft textarea', 'Plan the release')
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await pick('box')
  await ui.until(() => $('.thread-draft__since')?.textContent === "Site's conversation on box has started", "box's lead")
  expect($('.thread-draft textarea')).toBeNull()
  // Its machine there too, to move back: what was typed comes along.
  await ui.window!.click('.thread-draft--since [aria-label="Machine"]')
  await pick('local')
  await ui.until(() => $<HTMLTextAreaElement>('.thread-draft textarea')?.value === 'Plan the release', 'back on local, as it was')
  // Or Open: box's lead.
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await pick('box')
  await ui.until(() => Boolean($('.thread-draft__since')), "box's lead again")
  await ui.window!.click('Open')
  await ui.until(() => !$('.thread-draft') && $<HTMLElement>('.app__titlebar .thread__title')?.dataset.title === 'Lead Site', 'the lead')
})

it('offers every machine a thread can start on for a draft outside any project', async () => {
  ui = await mountUi({ window: true, machines: [siteOn('local', '/dev/site'), siteOn('box', '/box/site'), fakeMachine({ id: 'off', state: 'disconnected' })] })
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: '/tmp/scratch', title: 'Scratch' })
  await ui.until(() => chip('Machine') === 'local', 'the draft')
  await ui.window!.click('.thread-draft [aria-label="Machine"]')
  await ui.until(() => Boolean($('.machine-menu')), 'the machines')
  expect(machineRows()).toEqual(['local ✓', 'box'])
  await pick('box')
  // On box, in no folder: one of this computer's isn't box's.
  await ui.until(() => chip('Machine') === 'box', 'on box')
  expect($('.thread-draft__where')).toBeNull()
})

it("shows the machine's Thinking on Claude Agent's model at the nearest effort that model has", async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [{ value: 'mock/deep', label: 'Deep', group: 'Mock', thinking: ['off', 'low', 'medium', 'high', 'xhigh'] }],
    agents: [{ kind: 'claude-agent', title: 'Claude Agent', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'medium', 'high', 'max'] }] }],
    default: { model: 'claude-agent/sonnet', thinking: 'xhigh' },
  }
  const machine = fakeMachine({
    id: 'local', features: [...FEATURES],
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [],
      'profile.default': ({ cwd }: { cwd?: string }) => ({ root: cwd ?? '', from: 'none', fallback: { from: 'none' } }),
    },
  })
  ui = await mountUi({ window: true, machines: [machine] })
  // On the default, Claude Agent's Sonnet: xhigh, which it lacks, runs at max.
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: '/dev/site' })
  await ui.until(() => chip('Thinking') === 'max thinking', "Sonnet's nearest")
  // A model of Superego's that has it: as set.
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: '/dev/other', model: 'mock/deep' })
  await ui.until(() => chip('Thinking') === 'xhigh thinking', "Deep's own")
})

it('preserves bundled Lead over Claude Agent and Antigravity with no separate provider, matching predicted vs actual selection', async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [],
    agents: [
      {
        kind: 'claude-agent',
        title: 'Claude Agent',
        description: 'Runs your installed Claude Code',
        profile: 'claude',
        models: [
          { value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'medium', 'high', 'xhigh', 'max'] },
          { value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'medium', 'high', 'max'] },
        ],
      },
      {
        kind: 'antigravity-agent',
        title: 'Antigravity',
        description: 'Runs your Antigravity CLI',
        profile: 'antigravity',
        models: [
          { value: 'antigravity-agent/gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['low', 'medium', 'high'] },
        ],
      },
    ],
    default: { model: 'claude-agent/sonnet', thinking: 'xhigh' },
  }
  const project: Project = { id: 'site', name: 'Site', settings: {}, paths: ['/dev/site'], conversationProfile: 'lead', createdAt: 1, updatedAt: 1 }
  const startedParams: Record<string, unknown>[] = []
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    values: {
      projects: [project] as never,
      'claude-agent.claude': { installed: true, loggedIn: true, how: 'claude.ai', plan: 'max' } as never,
    },
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [{ name: 'lead', scope: 'app', dir: '', allowed: true }],
      'profile.default': () => ({ root: '/dev/site', from: 'none', fallback: { from: 'none' } }),
      'thread.resolve': (params: { profile?: string; model?: string; thinking?: string; conversation?: boolean }) => {
        const model = params.model ?? catalog.default.model!
        const isAgy = model.startsWith('antigravity-agent/')
        return {
          profile: { name: params.profile ?? 'lead', scope: 'app', dir: '/app/lead' },
          profileFrom: params.conversation ? 'conversation' : 'explicit',
          agent: isAgy ? 'antigravity-agent' : 'claude-agent',
          agentTitle: isAgy ? 'Antigravity' : 'Claude Agent',
          model,
          modelFrom: params.model ? 'explicit' : 'machine',
          thinking: params.thinking ?? (isAgy ? 'high' : 'max'),
          flexibleRole: true,
          available: true,
        }
      },
      'thread.start': (params: Record<string, unknown>) => {
        startedParams.push(params)
        return testThread({ id: 'lead-started', cwd: '/dev/site', profile: { name: 'lead', scope: 'app', dir: '/app/lead' } })
      },
    },
  })

  ui = await mountUi({ window: true, machines: [machine] })
  await ui.registry.router.dispatch('thread.draft', leadDraft)

  // Default resolves bundled Lead on Claude Agent with billing source and nearest thinking.
  await ui.until(() => $('.thread-draft__summary')?.textContent === 'Lead on Claude Agent · Sonnet · claude.ai (Claude Max plan)', 'predicted Lead on Claude Agent')
  expect(chip('Model')).toBe('Sonnet')
  expect(chip('Thinking')).toBe('max thinking')
  expect(chip('Profile')).toBeUndefined()

  // Pick Antigravity: bundled Lead role and project conversation stay intact, billing source updates.
  await ui.window!.click('.thread-draft [aria-label="Model"]')
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Gemini 2.5 Pro'), 'Antigravity model listed')
  $$('.model-picker__item').find((el) => el.textContent === 'Gemini 2.5 Pro')!.click()
  await ui.until(() => $('.thread-draft__summary')?.textContent === 'Lead on Antigravity · Gemini 2.5 Pro · Antigravity CLI sign-in', 'predicted Lead on Antigravity')
  expect($('.thread-draft__title')?.textContent).toBe('Site')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.placeholder).toBe('Message Site…')
  expect(chip('Thinking')).toBe('high thinking')

  // Send: actual thread.start params match the predicted selection (bundled Lead preserved).
  await ui.type('.thread-draft textarea', 'Audit the build')
  await ui.key('enter')
  await ui.until(() => startedParams.length === 1, 'started')
  expect(startedParams[0]).toMatchObject({
    cwd: '/dev/site',
    profile: 'lead',
    model: 'antigravity-agent/gemini-2.5-pro',
    conversation: true,
    prompt: 'Audit the build',
  })
})

it('handles unavailable choices and stale-catalog rejections without misleading fallback or lost drafts, and discards stale resolve responses', async () => {
  localStorage.clear()
  let signedOut = true
  let resolveOpus!: (value: unknown) => void
  const catalog = (): ModelCatalog => ({
    models: [],
    agents: [{
      kind: 'claude-agent',
      title: 'Claude Agent',
      description: 'Runs your installed Claude Code',
      profile: 'claude',
      models: [
        { value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'high'] },
        { value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'high'] },
      ],
      ...(signedOut ? { unavailable: "Claude Code isn't signed in here: run claude, then /login" } : {}),
    }],
    default: { model: 'claude-agent/sonnet', thinking: 'high' },
  })
  let startCount = 0
  let rejectNextStart = false
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => catalog(),
      'profile.list': () => [{ name: 'lead', scope: 'app', dir: '', allowed: true }, { name: 'custom', scope: 'user', dir: '/u/custom', allowed: true }],
      'profile.default': () => ({ root: '/dev/site', from: 'none', fallback: { from: 'none' } }),
      'thread.resolve': (params: { profile?: string; model?: string }) => {
        if (signedOut) {
          return {
            profileFrom: 'explicit',
            agentTitle: 'Superego',
            modelFrom: params.model ? 'explicit' : 'none',
            available: false,
            unavailable: { kind: 'model_unavailable', message: "Claude Code isn't signed in here: run claude, then /login", hint: 'Pick another model with Set up models.' },
          }
        }
        if (params.profile === 'custom' && params.model?.startsWith('claude-agent/')) {
          return {
            profileFrom: 'explicit',
            agentTitle: 'Superego',
            modelFrom: 'explicit',
            available: false,
            unavailable: { kind: 'invalid', message: "The custom profile runs on Superego, not Claude Agent: claude-agent/sonnet isn't one of its models", hint: 'Pick a profile that runs on Claude Agent, or none.' },
          }
        }
        if (params.model === 'claude-agent/opus') {
          return new Promise((resolve) => { resolveOpus = resolve })
        }
        return {
          profile: { name: params.profile ?? 'lead', scope: 'app', dir: '/app/lead' },
          profileFrom: 'explicit',
          agent: 'claude-agent',
          agentTitle: 'Claude Agent',
          model: params.model ?? 'claude-agent/sonnet',
          modelFrom: params.model ? 'explicit' : 'machine',
          thinking: 'high',
          flexibleRole: true,
          available: true,
        }
      },
      'thread.start': () => {
        startCount++
        if (rejectNextStart) {
          signedOut = true
          throw Object.assign(new Error("Claude Code isn't signed in here: run claude, then /login"), { kind: 'model_unavailable' })
        }
        return testThread({ id: 'ok', cwd: '/dev/site' })
      },
    },
  })

  ui = await mountUi({ window: true, machines: [machine] })
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: '/dev/site', profile: 'lead', title: 'Site' })

  // Unavailable default: no misleading fallback model, thinking hidden, alert shown, Send blocked, draft preserved.
  await ui.until(() => Boolean($('.thread-draft__error')?.textContent?.includes("Claude Code isn't signed in")), 'unavailable surfaced')
  expect(chip('Model')).toBe('Unavailable')
  expect(chip('Thinking')).toBeUndefined()
  expect($('.thread-draft__summary')).toBeNull()
  await ui.type('.thread-draft textarea', 'Do not lose this draft')
  expect($<HTMLButtonElement>('.thread-draft .composer__send')!.disabled).toBe(true)
  await ui.key('enter')
  expect(startCount).toBe(0)
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe('Do not lose this draft')

  // Sign in and open a fresh draft to test stale resolve ordering + stale-catalog rejection.
  signedOut = false
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: '/dev/other', profile: 'lead', title: 'Other' })
  await ui.until(() => $('.thread-draft__summary')?.textContent === 'Lead on Claude Agent · Sonnet · Claude Code sign-in', 'resolved Sonnet')

  // Pick Opus (slow resolve), then immediately pick Sonnet (fast resolve): stale Opus answer must be ignored.
  await ui.window!.click('.thread-draft [aria-label="Model"]')
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Opus'), 'Opus listed')
  $$('.model-picker__item').find((el) => el.textContent === 'Opus')!.click()
  await ui.until(() => typeof resolveOpus === 'function', 'Opus resolve in flight')
  await ui.window!.click('.thread-draft [aria-label="Model"]')
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Sonnet'), 'Sonnet listed')
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  await ui.until(() => $('.thread-draft__summary')?.textContent === 'Lead on Claude Agent · Sonnet · Claude Code sign-in', 'Sonnet resolved')
  resolveOpus({
    profile: { name: 'lead', scope: 'app', dir: '/app/lead' },
    profileFrom: 'explicit',
    agent: 'claude-agent',
    agentTitle: 'Claude Agent',
    model: 'claude-agent/opus',
    modelFrom: 'explicit',
    thinking: 'high',
    flexibleRole: true,
    available: true,
  })
  await new Promise((r) => setTimeout(r, 30))
  expect($('.thread-draft__summary')?.textContent).toBe('Lead on Claude Agent · Sonnet · Claude Code sign-in')

  // Custom native profile stays respected when picking a vendor model: daemon rejects the mismatch instead of overwriting profile.
  await ui.window!.click('.thread-draft [aria-label="Profile"]')
  await pick('custom')
  await ui.until(() => chip('Profile') === 'custom', 'custom profile picked')
  await ui.window!.click('.thread-draft [aria-label="Model"]')
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Sonnet'), 'Sonnet listed')
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  await ui.until(() => Boolean($('.thread-draft__error')?.textContent?.includes('The custom profile runs on Superego, not Claude Agent')), 'custom profile mismatch surfaced')
  expect(chip('Profile')).toBe('custom')

  // Switch back to lead, type a draft, then simulate stale-catalog rejection on thread.start: draft preserved and refreshed.
  await ui.window!.click('.thread-draft [aria-label="Profile"]')
  await pick('lead')
  await ui.until(() => $('.thread-draft__summary')?.textContent === 'Lead on Claude Agent · Sonnet · Claude Code sign-in', 'lead restored')
  await ui.type('.thread-draft textarea', 'Keep me on rejection')
  rejectNextStart = true
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread-draft__error')?.textContent?.includes("Claude Code isn't signed in")), 'rejection surfaced')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe('Keep me on rejection')
})

it('keeps all models open in drafts on implicit kind profiles and sends the chosen model to thread.start', async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: ['low', 'high'] }],
    favourites: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic' }],
    agents: [
      {
        kind: 'claude-agent',
        title: 'Claude Agent',
        profile: 'claude',
        models: [
          { value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'high'] },
          { value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'high'] },
        ],
      },
      {
        kind: 'antigravity-agent',
        title: 'Antigravity',
        profile: 'antigravity',
        models: [{ value: 'antigravity-agent/gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['low', 'medium'] }],
      },
    ],
    default: { model: 'claude-agent/opus', thinking: 'high' },
  }
  const started: Record<string, unknown>[] = []
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [
        { name: 'claude', scope: 'user', dir: '/u/claude', allowed: true, agent: 'claude-agent' },
        { name: 'antigravity', scope: 'user', dir: '/u/antigravity', allowed: true, agent: 'antigravity-agent' },
      ],
      'profile.default': () => ({ root: '/dev/site', from: 'none', fallback: { from: 'none' } }),
      'thread.resolve': (params: { profile?: string; model?: string; thinking?: string }) => {
        const model = params.model ?? 'claude-agent/opus'
        const isAgy = model.startsWith('antigravity-agent/')
        const kindProfile = isAgy ? 'antigravity' : 'claude'
        return {
          profile: { name: kindProfile, scope: 'user', dir: `/u/${kindProfile}` },
          profileFrom: params.profile ? 'explicit' : 'kind',
          agent: isAgy ? 'antigravity-agent' : 'claude-agent',
          agentTitle: isAgy ? 'Antigravity' : 'Claude Agent',
          model,
          modelFrom: params.model ? 'explicit' : 'machine',
          thinking: params.thinking ?? 'high',
          available: true,
        }
      },
      'thread.start': (params: Record<string, unknown>) => {
        started.push(params)
        return testThread({ id: 'draft-started-1', cwd: '/dev/site' })
      },
    },
  })

  ui = await mountUi({ window: true, machines: [machine] })
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: '/dev/site', title: 'Draft pick' })
  await ui.until(() => $('.thread-draft__summary')?.textContent?.startsWith('Claude Agent · Opus') === true, 'implicit draft resolved')

  // First click shows Favourites, Claude Agent, and Antigravity.
  $('.thread-draft [aria-label="Model"]')!.click()
  await ui.until(() => $$('.model-picker__heading-title').length === 3, 'all groups shown on first click')
  expect($$('.model-picker__heading-title').map((el) => el.textContent)).toEqual(['Favourites', 'Claude Agent', 'Antigravity'])

  // Picking Sonnet on the implicit profile keeps all choices open on the next click.
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  await ui.until(() => $('.thread-draft__summary')?.textContent?.startsWith('Claude Agent · Sonnet') === true, 'Sonnet resolved')
  $('.thread-draft [aria-label="Model"]')!.click()
  await ui.until(() => $$('.model-picker__heading-title').length === 3, 'all groups still shown after picking')
  expect($$('.model-picker__heading-title').map((el) => el.textContent)).toEqual(['Favourites', 'Claude Agent', 'Antigravity'])

  // Switch to Antigravity and send: draft text preserved until sent, thread.start receives chosen model without explicit profile.
  $$('.model-picker__item').find((el) => el.textContent === 'Gemini 2.5 Pro')!.click()
  await ui.until(() => $('.thread-draft__summary')?.textContent?.startsWith('Antigravity · Gemini 2.5 Pro') === true, 'Antigravity resolved')
  await ui.type('.thread-draft textarea', 'Continue on Antigravity')
  await ui.key('enter')
  await ui.until(() => started.length === 1, 'draft started')
  expect(started[0]).toMatchObject({ cwd: '/dev/site', model: 'antigravity-agent/gemini-2.5-pro', prompt: 'Continue on Antigravity' })
  expect(started[0]).not.toHaveProperty('profile')
})

it('shows the vendor unavailable cause on a saved draft after CLI removal and lets the user switch models without losing text', async () => {
  localStorage.clear()
  dir = await mkdtemp(join(tmpdir(), 'superego-draft-unavail-'))
  const site = join(dir, 'site')
  await mkdir(site)

  let claudeInstalled = true
  const noopTurn = defineTask<Record<string, never>, { phase: 'run' }, { entryId: EntryId }>({
    name: 'claude-agent.turn', version: 1, initial: () => ({ phase: 'run' }),
    phases: {
      run: async (_task, runtime, context) => {
        await runtime.commit(async (tx) => {
          const entry = await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [] as never })
          return { status: 'terminal', outcome: { status: 'completed', result: { entryId: entry.id } } }
        }, context)
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
    },
  })
  const fakeClaude = defineDaemonExtension({
    name: 'claude-agent', version: '1.0.0', api: '^5.9', title: 'Claude Agent',
    setup(superego) {
      superego.agentKind({
        name: 'claude-agent',
        runner: noopTurn,
        menu: () => claudeInstalled
          ? { title: 'Claude Agent', models: [{ value: 'opus', label: 'Opus', thinking: ['low', 'high'] }] }
          : { unavailable: "Claude Agent isn't installed here" },
        profile: { name: 'claude', async make() {} },
      })
    },
  })

  daemon = await testDaemon({ model: 'echo', extensions: [fakeClaude] })
  await writeFile(join(daemon.dataDir, 'models.json'), JSON.stringify({
    providers: { mock: { name: 'Mock', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'plain', name: 'Plain' }] } },
  }))
  await daemon.until(async () => {
    const cat = await daemon!.call<ModelCatalog>('agent.models', {})
    return cat.models.some((m) => m.value === 'mock/plain')
      && Boolean(cat.agents?.some((a) => a.kind === 'claude-agent'))
  }, 'catalog ready')

  ui = await mountUi({ window: true, machines: [daemon] })
  const savedDraft = { machine: 'local', cwd: site, title: 'Saved work' }
  await ui.registry.router.dispatch('thread.draft', savedDraft)
  await ui.until(() => Boolean(chip('Model')) && !$<HTMLButtonElement>('.thread-draft [aria-label="Model"]')!.disabled, 'draft ready')

  // Pick Claude Agent's Opus, type a draft message, and switch away so the draft is saved.
  await ui.window!.click('.thread-draft [aria-label="Model"]')
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Opus'), 'Opus listed')
  $$('.model-picker__item').find((el) => el.textContent === 'Opus')!.click()
  await ui.until(() => chip('Model') === 'Claude Agent · Opus', 'Opus picked')
  await ui.type('.thread-draft textarea', 'Keep this draft text')
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: site, title: 'Other draft' })
  await ui.until(() => $('.thread-draft__title')?.textContent === 'Other draft', 'switched away')

  // Remove the Claude CLI and return to the saved draft: exact vendor cause shown, Send blocked, text kept.
  claudeInstalled = false
  await ui.registry.router.dispatch('thread.draft', savedDraft)
  await ui.until(() => Boolean($('.thread-draft__error')?.textContent?.includes("Claude Agent isn't installed here")), 'vendor cause shown')
  expect($('.thread-draft__error')?.textContent).not.toContain('sign in to its provider first')
  expect($<HTMLButtonElement>('.thread-draft .composer__send')!.disabled).toBe(true)
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe('Keep this draft text')

  // Pick another model from the Model menu without losing typed text, and start the thread.
  await ui.window!.click('.thread-draft [aria-label="Model"]')
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Plain'), 'Plain listed')
  $$('.model-picker__item').find((el) => el.textContent === 'Plain')!.click()
  await ui.until(() => chip('Model') === 'Plain' && !$('.thread-draft__error'), 'switched to Plain')
  expect($<HTMLTextAreaElement>('.thread-draft textarea')!.value).toBe('Keep this draft text')
  expect($<HTMLButtonElement>('.thread-draft .composer__send')!.disabled).toBe(false)
})
