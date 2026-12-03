// @vitest-environment happy-dom
// A draft (a thread not started yet) drawn whole over a real daemon: the profile, model and thinking it starts with,
// as chips beside Attach, starting from the draft's own; picked anew, kept with the draft as what's typed is, and sent
// as it starts. A lead draft overtaken by a lead offers it instead; one whose thread isn't listed yet stays, starting;
// its files are kept with it.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { FEATURES, type ActionLogEntry, type ModelCatalog } from '@superego/protocol'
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
  values: { projects: [{ id: 'site', name: 'Site', settings: {}, paths: ['/dev/site'], createdAt: 1, updatedAt: 1, ...(lead ? { machineSettings: { 'local-daemon': { leadThread: lead } } } : {}) }] as never },
  methods: { 'thread.start': () => testThread({ id: 'unlisted', cwd: '/dev/site' }) },
})
const leadDraft = { machine: 'local', cwd: '/dev/site', profile: 'lead', title: 'Lead Site' }

it('offers the lead a lead draft was overtaken by, instead of starting a second one', async () => {
  ui = await mountUi({ window: true, machines: [site('site-lead')] })
  await ui.registry.router.dispatch('thread.draft', leadDraft)
  await ui.until(() => Boolean($('.thread-draft__since')), 'the lead it has')
  expect($('.thread-draft__since')?.textContent).toBe('Site has a lead on local')
  expect($('.thread-draft textarea')).toBeNull()
  await ui.window!.click('Open')
  await ui.until(() => !$('.thread-draft') && $('.app__titlebar .titlebar__title')?.textContent?.includes('Lead Site') === true, 'the lead')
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
