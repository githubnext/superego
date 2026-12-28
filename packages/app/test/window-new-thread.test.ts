// @vitest-environment happy-dom
// ⌘N's dialog drawn whole over real daemons: where (a project, on one of the machines with a folder of it; or any
// folder: the machine, then a folder on it from those its threads worked in, archived ones' too), the prompt, the
// composer it is in a thread, files and all, then the model, and under Advanced the profile, thinking and a worktree;
// each field a ⌃digit away.
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FEATURES, MESSAGE_ENTRY, type ModelCatalog } from '@superegotools/protocol'
import { daemonMachine, fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import worktrees from '../../../extensions/worktrees/src/ui.tsx'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const focused = () => document.activeElement?.getAttribute('aria-label')
const folder = () => $<HTMLInputElement>('.new-thread [aria-label="Folder"]')!.value
const listed = () => $$('.folder-field__name').map((row) => row.textContent)
/** What's said beside the model: what it runs on, then how it's signed in. */
const runs = () => $$('.new-thread__summary .start-summary__line').map((line) => line.textContent).join(' · ')
const model = () => $('.new-thread [aria-label="Model"]')?.textContent ?? ''
const keyed = (labels: string[]) => labels.map((l) => navigator.platform.startsWith('Mac') ? l : l.replaceAll('⌃', 'Alt+'))

let dir: string
let daemons: TestDaemon[] = []
let ui: TestWindow | undefined
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-new-thread-')) })
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await Promise.all(daemons.map((d) => d.close()))
  daemons = []
  await rm(dir, { recursive: true, force: true })
})
const folders = async (...names: string[]) => Promise.all(names.map(async (name) => {
  await mkdir(join(dir, name))
  return join(dir, name)
}))

it('goes field to field by its choice keys (⌃2–⌃7 with no project, Alt off macOS), and offers the folders each machine worked in, archived threads’ too', async () => {
  const [ledger, notes, garden] = await folders('ledger', 'notes', 'garden')
  const local = await testDaemon({ model: 'echo' })
  const box = await testDaemon({ model: 'echo' })
  daemons = [local, box]
  const old = await local.thread(undefined, { cwd: ledger })
  await local.call('thread.archive', { thread: old.id })
  await local.thread(undefined, { cwd: notes })
  await box.thread(undefined, { cwd: garden })
  ui = await mountUi({ window: true, machines: [local, daemonMachine(box, 'box')] })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread')), 'the dialog')

  // Two machines: it opens on the machine, the folder its threads worked in last in (once the window has them).
  expect(focused()).toBe('Machine')
  await ui.until(() => folder() === notes, 'the folder its threads worked in last')
  // Each field's key, shown beside its name.
  // The profile and thinking under Advanced, shut, their keys on it.
  expect($$('.new-thread__label').map((label) => label.textContent)).toEqual(keyed(['Machine⌃2', 'Folder⌃3', 'Prompt⌃4', 'Model⌃6']))
  expect($('.new-thread__disclosure')!.textContent).toBe(keyed(['Advanced⌃5⌃7'])[0])

  // No project: nothing to pick one from.
  expect($('.new-thread__projects')).toBeNull()
  await ui.key('choice+3')
  expect(focused()).toBe('Folder')
  await ui.until(() => listed().join() === 'notes,ledger', "the machine's folders, the archived thread's after")
  await ui.type('.new-thread [aria-label="Folder"]', 'led')
  await ui.until(() => listed().join() === 'ledger', 'narrowed as typed')
  await ui.key('enter')
  expect(folder()).toBe(ledger)
  expect(listed()).toEqual([])

  // Another machine: its own folders.
  await ui.key('choice+2')
  expect(focused()).toBe('Machine')
  const machine = $<HTMLSelectElement>('.new-thread [aria-label="Machine"]')!
  machine.value = 'box'
  machine.dispatchEvent(new (machine.ownerDocument.defaultView as unknown as typeof globalThis).Event('change', { bubbles: true }))
  await ui.until(() => folder() === garden, "the other machine's last folder")

  await ui.key('choice+4')
  expect(focused()).toBe('Prompt')
  // ⌃5 opens Advanced, and goes to the profile once the machine's are listed.
  await ui.key('choice+5')
  await ui.until(() => $<HTMLSelectElement>('.new-thread [aria-label="Profile"]')?.disabled === false, 'Profile ready')
  await ui.key('choice+5')
  expect(focused()).toBe('Profile')
  // Esc with the folder's list open closes only the list.
  await ui.key('choice+3')
  await ui.until(() => listed().length > 0, 'the list open')
  await ui.key('escape')
  expect(Boolean($('.new-thread'))).toBe(true)
  expect(listed()).toEqual([])
})

it('sends the files picked in the prompt with the first message', async () => {
  const [project] = await folders('project')
  const local = await testDaemon({ model: 'echo' })
  daemons = [local]
  ui = await mountUi({ window: true, machines: [local] })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Prompt"]')), 'the dialog')
  // One machine: it opens on the folder.
  expect(focused()).toBe('Folder')
  await ui.type('.new-thread [aria-label="Folder"]', project!)

  const picker = $<HTMLInputElement>('.new-thread input[type=file]')!
  const view = picker.ownerDocument.defaultView as unknown as typeof globalThis
  Object.defineProperty(picker, 'files', { configurable: true, value: [new view.File(['a note'], 'note.txt', { type: 'text/plain' })] })
  await ui.type('.new-thread [aria-label="Prompt"]', 'read this')
  let finish!: () => void
  const original = FileReader.prototype.readAsDataURL
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, file) {
    finish = () => original.call(this, file)
  })
  try {
    picker.dispatchEvent(new view.Event('change', { bubbles: true }))
    await ui.key('enter')
    await ui.key('mod+enter')
    expect($('.new-thread .composer__reading')).toBeTruthy()
    finish()
  } finally { read.mockRestore() }
  await ui.until(() => $('.new-thread .attachment__name')?.textContent === 'note.txt', 'the file waiting in the prompt')
  expect(await local.call('thread.list', {})).toEqual([])
  await ui.key('enter')
  await ui.until(() => !$('.new-thread'), 'started')
  const [thread] = await local.call<{ id: string; cwd: string }[]>('thread.list', {})
  expect(thread!.cwd).toBe(project)
  await local.idle(thread!.id)
  const sent = (JSON.parse(await local.transcript(thread!.id)) as { kind: string; model?: { content: { type: string; text?: string }[] }[] }[])
    .find((e) => e.kind === MESSAGE_ENTRY)!.model![0]!.content
  expect(sent[0]?.text).toBe('read this')
  expect(sent.some((block) => block.text?.startsWith('<attachment name="note.txt"'))).toBe(true)

  // Started, its prompt is gone: the dialog opens empty next time.
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Prompt"]')), 'the dialog again')
  expect($<HTMLTextAreaElement>('.new-thread [aria-label="Prompt"]')!.value).toBe('')
})

it('keeps the prompt as a draft when closed without starting', async () => {
  const local = await testDaemon({ model: 'echo' })
  daemons = [local]
  ui = await mountUi({ window: true, machines: [local] })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Prompt"]')), 'the dialog')
  await ui.type('.new-thread [aria-label="Prompt"]', 'half a thought')
  await ui.key('escape')
  await ui.until(() => !$('.new-thread'), 'closed')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Prompt"]')), 'the dialog again')
  expect($<HTMLTextAreaElement>('.new-thread [aria-label="Prompt"]')!.value).toBe('half a thought')
})

it('starts beside the thread shown: in its folder, on the prompt', async () => {
  const [ledger] = await folders('ledger')
  const local = await testDaemon({ model: 'echo' })
  const box = await testDaemon({ model: 'echo' })
  daemons = [local, box]
  const shown = await local.thread(undefined, { cwd: ledger })
  ui = await mountUi({ window: true, machines: [local, daemonMachine(box, 'box')], select: { thread: shown.id } })
  await ui.until(() => Boolean($('.app__main .thread')), 'the thread shown')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Prompt"]')), 'the dialog')
  expect(focused()).toBe('Prompt')
  expect(folder()).toBe(ledger)
  expect($<HTMLSelectElement>('.new-thread [aria-label="Machine"]')!.value).toBe('local')
})

it("opened before the window has its threads: fills the folder in as they're listed, and the thread drawn behind it doesn't take the focus", async () => {
  const [ledger] = await folders('ledger')
  const local = await testDaemon({ model: 'echo' })
  const box = await testDaemon({ model: 'echo' })
  daemons = [local, box]
  const shown = await local.thread(undefined, { cwd: ledger })
  // The window's list of local's threads held back until the dialog is open.
  let list!: () => void
  const listed = new Promise<void>((resolve) => { list = resolve })
  const slow = daemonMachine(local)
  const call = slow.call
  slow.call = async (method, params) => {
    const answer = await call(method, params)
    if (method === 'threads.watch') await listed
    return answer
  }
  ui = await mountUi({ window: true, machines: [slow, daemonMachine(box, 'box')], select: { thread: shown.id } })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Prompt"]')), 'the dialog')
  expect(focused()).toBe('Machine')
  expect(folder()).toBe('')

  list()
  await ui.until(() => folder() === ledger, 'the folder, once the threads are listed')
  await ui.until(() => Boolean($('.app__main .thread .composer textarea')), 'the thread drawn behind')
  expect(focused()).toBe('Machine')
})

const project = (daemon: TestDaemon, params: Record<string, unknown>) => daemon.call<{ id: string }>('action.run', { id: 'project.create', params })
const pill = (name: string) => $$('.new-thread__project').find((p) => p.lastElementChild?.textContent === name)
/** A pill pressed, as a pointer does: focused, then clicked. */
const choose = (name: string) => { const p = pill(name)!; p.focus(); p.click() }
const path = () => $('.new-thread__path')?.textContent
const machines = () => $$('.new-thread__seat .superego-segmented__item').map((b) => `${b.textContent}${b.hasAttribute('data-pressed') ? '*' : ''}`)

it('picks a project first: on a machine with a folder of it (a switch where there are several), any folder after them', async () => {
  const [ledger, boxLedger, notes] = await folders('ledger', 'box-ledger', 'notes')
  const local = await testDaemon({ model: 'echo' })
  const box = await testDaemon({ model: 'echo' })
  daemons = [local, box]
  // Ledger on both machines (the box joining this computer's), Notes on the box alone.
  const made = await project(local, { path: ledger, name: 'Ledger', icon: '🧾' })
  const records = await local.call<{ id: string }[]>('action.run', { id: 'project.records', params: {} })
  await box.call('action.run', { id: 'project.join', params: { project: records.find((r) => r.id === made.id), path: boxLedger } })
  await project(box, { path: notes, name: 'Notes' })
  ui = await mountUi({ window: true, machines: [local, daemonMachine(box, 'box')] })
  await ui.until(() => $$('.psb-project').length === 2, 'the projects listed')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__projects')), 'the dialog')

  // The first listed, picked; on this computer, in its folder there; the prompt to write.
  const pills = () => $$('.new-thread__project').map((p) => `${p.lastElementChild?.textContent}${p.getAttribute('aria-checked') === 'true' ? '*' : ''}`)
  expect(pills().at(-1)).toBe('Any folder…')
  expect(pills().filter((p) => p.endsWith('*'))).toHaveLength(1)
  choose('Ledger')
  await ui.until(() => path() === ledger, "Ledger's folder here")
  expect(machines()).toEqual(['local*', 'box'])
  expect($('.new-thread [aria-label="Folder"]')).toBeNull()
  expect($$('.new-thread__label').map((label) => label.textContent)).toEqual(keyed(['Project⌃1', 'Prompt⌃4', 'Model⌃6']))

  // The box: its folder of it.
  $$('.new-thread__seat .superego-segmented__item')[1]!.click()
  await ui.until(() => path() === boxLedger, "Ledger's folder on the box")
  // Keys: the project, the machine.
  await ui.key('choice+1')
  expect(document.activeElement?.textContent).toBe('🧾Ledger')
  await ui.key('choice+2')
  expect(document.activeElement?.textContent).toBe('box')

  // On one machine: that machine named, no switch.
  choose('Notes')
  await ui.until(() => path() === notes, "Notes' folder")
  expect(machines()).toEqual([])
  expect($('.new-thread__machine')?.textContent).toBe('box')

  // Any folder: the machine and a folder on it.
  choose('Any folder…')
  await ui.until(() => Boolean($('.new-thread [aria-label="Folder"]')), 'the folder field')
  expect($<HTMLSelectElement>('.new-thread [aria-label="Machine"]')!.value).toBe('box')
  expect(path()).toBeUndefined()
  await ui.key('choice+3')
  expect(focused()).toBe('Folder')
  await ui.key('escape')

  // Back to Ledger, on the box still, and started there with ⌘⏎.
  choose('Ledger')
  await ui.until(() => path() === boxLedger, 'Ledger on the box')
  await ui.key('mod+enter')
  await ui.until(() => !$('.new-thread'), 'started')
  const [thread] = await box.call<{ cwd: string }[]>('thread.list', {})
  expect(thread!.cwd).toBe(boxLedger)

  // Next time: Ledger again, where it was last.
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__projects')), 'the dialog again')
  expect(pill('Ledger')?.getAttribute('aria-checked')).toBe('true')
})

it("opened for a thread's folder: its project picked where it's one's, any folder where it isn't", async () => {
  const [ledger, scratch] = await folders('ledger', 'scratch')
  const local = await testDaemon({ model: 'echo' })
  daemons = [local]
  await project(local, { path: ledger, name: 'Ledger' })
  const inLedger = await local.thread(undefined, { cwd: ledger })
  const loose = await local.thread(undefined, { cwd: scratch })
  ui = await mountUi({ window: true, machines: [local], select: { thread: inLedger.id } })
  await ui.until(() => Boolean($('.app__main .thread')), 'the thread shown')
  await ui.key('mod+n')
  await ui.until(() => path() === ledger, 'its project')
  expect(pill('Ledger')?.getAttribute('aria-checked')).toBe('true')
  expect(focused()).toBe('Prompt')
  expect($('.new-thread__machine')?.textContent).toBe('local')
  await ui.key('escape')
  await ui.until(() => !$('.new-thread'), 'closed')

  await ui.unmount()
  ui = await mountUi({ window: true, machines: [local], select: { thread: loose.id } })
  await ui.until(() => Boolean($('.app__main .thread')), 'the loose thread shown')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Folder"]')), 'any folder')
  expect(pill('Any folder…')?.getAttribute('aria-checked')).toBe('true')
  expect(folder()).toBe(scratch)
  expect(focused()).toBe('Prompt')
})

it('narrows the projects and the machines as their names are typed over them', async () => {
  const [gunk, guide, bigGun, shotgunner, ledger, boxLedger] = await folders('gunk', 'guide', 'big-gun', 'shotgunner', 'ledger', 'box-ledger')
  const local = await testDaemon({ model: 'echo' })
  const box = await testDaemon({ model: 'echo' })
  daemons = [local, box]
  for (const [path, name] of [[gunk, 'Gunk'], [guide, 'Guide'], [bigGun, 'Big gun'], [shotgunner, 'Shotgunner']] as const) await project(local, { path, name })
  const made = await project(local, { path: ledger, name: 'Ledger' })
  const records = await local.call<{ id: string }[]>('action.run', { id: 'project.records', params: {} })
  await box.call('action.run', { id: 'project.join', params: { project: records.find((r) => r.id === made.id), path: boxLedger } })
  ui = await mountUi({ window: true, machines: [local, daemonMachine(box, 'box')] })
  await ui.until(() => $$('.psb-project').length === 5, 'the projects listed')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__projects')), 'the dialog')
  choose('Ledger')
  await ui.until(() => path() === ledger, 'Ledger picked')

  const names = () => $$('.new-thread__project').map((p) => p.lastElementChild?.textContent)
  const filter = () => $('.new-thread .type-filter')?.textContent
  const at = () => document.activeElement?.textContent?.replace(/^\W+/u, '')
  const typed = async (text: string) => { for (const c of text) await ui!.key(c) }
  await ui.key('choice+1')
  // Typed: those that match, a name's start first, then a word's, then anywhere in it; the best highlighted, none picked.
  await typed('gun')
  expect(filter()).toBe('gun')
  expect(names()).toEqual(['Gunk', 'Big gun', 'Shotgunner', 'Any folder…'])
  expect(at()).toBe('Gunk')
  expect(pill('Ledger')).toBeUndefined()
  // Arrows move the highlight among them, picking nothing.
  await ui.key('down')
  expect(at()).toBe('Big gun')
  expect(path()).toBe(ledger)
  // Backspace widens it, the best highlighted again (matching as well, in the sidebar's order).
  await ui.key('backspace')
  expect(filter()).toBe('gu')
  expect(names()).toEqual(['Guide', 'Gunk', 'Big gun', 'Shotgunner', 'Any folder…'])
  expect(at()).toBe('Guide')
  // Nothing matching: Any folder… alone.
  await typed('xq')
  expect(names()).toEqual(['Any folder…'])
  // Escape clears it, back on the one picked; a second closes the dialog.
  await ui.key('escape')
  expect(filter()).toBeUndefined()
  expect(names()).toHaveLength(6)
  expect(at()).toBe('Ledger')
  expect(Boolean($('.new-thread'))).toBe(true)
  await ui.key('escape')
  await ui.until(() => !$('.new-thread'), 'closed')

  // One match: ⏎ picks it.
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__projects')), 'the dialog again')
  choose('Gunk')
  await ui.until(() => path() === gunk, 'Gunk picked')
  await typed('LEDG')
  expect(names()).toEqual(['Ledger', 'Any folder…'])
  await ui.key('enter')
  await ui.until(() => path() === ledger, 'Ledger picked by ⏎')
  expect(filter()).toBeUndefined()
  expect(pill('Ledger')?.getAttribute('aria-checked')).toBe('true')
  expect(at()).toBe('Ledger')

  // The machines: typed over, narrowed to those that match, the best focused; ⏎ picks it.
  await ui.key('choice+2')
  expect(at()).toBe('local')
  await ui.key('b')
  expect(machines()).toEqual(['box'])
  expect(filter()).toBe('b')
  expect(at()).toBe('box')
  await ui.key('enter')
  await ui.until(() => path() === boxLedger, 'on the box')
  expect(machines()).toEqual(['local', 'box*'])
  expect(at()).toBe('box')
  await typed('zz')
  expect(machines()).toEqual([])
  await ui.key('escape')
  expect(machines()).toEqual(['local', 'box*'])
  expect(Boolean($('.new-thread'))).toBe(true)
})

it('shows daemon-resolved runner, model, and billing source in New thread, preserves bundled Lead and pinned custom profiles, and blocks unavailable choices without losing the prompt', async () => {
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
          { value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'high'] },
          { value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'high'] },
        ],
      },
      {
        kind: 'antigravity-agent',
        title: 'Antigravity',
        description: 'Runs your Antigravity CLI',
        profile: 'antigravity',
        models: [
          { value: 'antigravity-agent/gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['low', 'medium'] },
        ],
        unavailable: "Antigravity isn't signed in here: run agy acp --login",
      },
    ],
    default: { model: 'claude-agent/opus', thinking: 'high' },
  }
  const started: Record<string, unknown>[] = []
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    values: { 'claude-agent.claude': { installed: true, loggedIn: true, how: 'claude.ai', plan: 'max' } as never },
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [
        { name: 'lead', scope: 'app', dir: '/app/lead', allowed: true },
        { name: 'my-claude', scope: 'user', dir: '/u/my-claude', allowed: true, agent: 'claude-agent' },
        { name: 'native-only', scope: 'user', dir: '/u/native-only', allowed: true },
      ],
      'profile.default': () => ({ root: '/tmp/work', from: 'none', fallback: { from: 'none' } }),
      'thread.resolve': (params: { profile?: string; model?: string; thinking?: string }) => {
        if (params.profile === 'native-only') {
          return {
            profile: { name: 'native-only', scope: 'user', dir: '/u/native-only' },
            profileFrom: 'explicit',
            agentTitle: 'Superego',
            modelFrom: 'none',
            available: false,
            unavailable: { kind: 'no_model', message: 'No model is available', hint: 'Sign in to a provider in Settings.' },
          }
        }
        const model = params.model ?? 'claude-agent/opus'
        const isLead = params.profile === 'lead'
        const profileName = params.profile ?? 'claude'
        return {
          profile: { name: profileName, scope: isLead ? 'app' : 'user', dir: isLead ? '/app/lead' : `/u/${profileName}` },
          profileFrom: params.profile ? 'explicit' : 'kind',
          agent: 'claude-agent',
          agentTitle: 'Claude Agent',
          model,
          modelFrom: params.model ? 'explicit' : 'machine',
          thinking: params.thinking ?? 'high',
          ...(isLead ? { flexibleRole: true } : {}),
          available: true,
        }
      },
      'thread.start': (params: Record<string, unknown>) => {
        started.push(params)
        return testThread({ id: 'created-1', cwd: '/tmp/work' })
      },
    },
  })

  ui = await mountUi({ window: true, machines: [machine] })
  await ui.key('mod+n')
  await ui.until(() => runs() === 'Claude Agent · claude.ai (Claude Max plan)' && model() === 'Default · Opus', 'default Claude Agent resolved')
  await ui.type('.new-thread [aria-label="Prompt"]', 'Ship the picker')
  $('.new-thread__disclosure')!.click()
  await ui.until(() => Boolean($('.new-thread select[aria-label="Profile"]')), 'Advanced open')

  // Pick native-only profile (no native providers signed in): Start blocked, unavailable shown, prompt preserved.
  const profileSelect = $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!
  const view = profileSelect.ownerDocument.defaultView as unknown as typeof globalThis
  profileSelect.value = 'native-only'
  profileSelect.dispatchEvent(new view.Event('change', { bubbles: true }))
  await ui.until(() => Boolean($('.new-thread__error')?.textContent?.includes('Set up models')), 'no_model surfaced')
  const startBtn = () => $$('.new-thread__foot button').find((b) => b.textContent?.startsWith('Start')) as HTMLButtonElement
  expect(startBtn().disabled).toBe(true)
  await ui.key('mod+enter')
  expect(started).toHaveLength(0)
  expect($<HTMLTextAreaElement>('.new-thread [aria-label="Prompt"]')!.value).toBe('Ship the picker')

  // Pick pinned custom profile my-claude: scoped to Claude Agent, keeps custom profile name in summary.
  profileSelect.value = 'my-claude'
  profileSelect.dispatchEvent(new view.Event('change', { bubbles: true }))
  await ui.until(() => runs() === 'my-claude on Claude Agent · claude.ai (Claude Max plan)', 'pinned custom profile resolved')
  expect(startBtn().disabled).toBe(false)

  // Pick bundled Lead and switch to Sonnet: Lead role stays intact and thread.start matches prediction.
  profileSelect.value = 'lead'
  profileSelect.dispatchEvent(new view.Event('change', { bubbles: true }))
  await ui.until(() => runs() === 'Lead on Claude Agent · claude.ai (Claude Max plan)', 'bundled Lead resolved')
  $('.new-thread [aria-label="Model"]')!.click()
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Sonnet'), 'Sonnet listed')
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  await ui.until(() => runs() === 'Lead on Claude Agent · claude.ai (Claude Max plan)' && model() === 'Claude Agent · Sonnet', 'Lead on Sonnet resolved')
  expect(profileSelect.value).toBe('lead')

  await ui.key('mod+enter')
  await ui.until(() => started.length === 1, 'started')
  expect(started[0]).toMatchObject({ profile: 'lead', model: 'claude-agent/sonnet', prompt: 'Ship the picker' })
})

it('keeps all models open on first click and after picking on implicit kind profiles, preserves explicit/folder pins and legacy daemons, and sends the picked model to thread.start', async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [
      { value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: ['low', 'high'] },
    ],
    favourites: [
      { value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic' },
    ],
    agents: [
      {
        kind: 'claude-agent',
        title: 'Claude Agent',
        description: 'Runs your installed Claude Code',
        profile: 'claude',
        models: [
          { value: 'claude-agent/opus', label: 'Opus', thinking: ['low', 'high'] },
          { value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['low', 'high'] },
        ],
      },
      {
        kind: 'antigravity-agent',
        title: 'Antigravity',
        description: 'Runs your Antigravity CLI',
        profile: 'antigravity',
        models: [
          { value: 'antigravity-agent/gemini-2.5-pro', label: 'Gemini 2.5 Pro', thinking: ['low', 'medium'] },
        ],
      },
    ],
    default: { model: 'claude-agent/opus', thinking: 'high' },
  }
  const started: Record<string, unknown>[] = []
  let folderPinned = false
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [
        { name: 'lead', scope: 'app', dir: '/app/lead', allowed: true },
        { name: 'claude', scope: 'user', dir: '/u/claude', allowed: true, agent: 'claude-agent' },
        { name: 'antigravity', scope: 'user', dir: '/u/antigravity', allowed: true, agent: 'antigravity-agent' },
        { name: 'my-claude', scope: 'user', dir: '/u/my-claude', allowed: true, agent: 'claude-agent' },
      ],
      'profile.default': () => folderPinned
        ? { root: '/tmp/work', from: 'project', profile: 'my-claude', fallback: { from: 'none' } }
        : { root: '/tmp/work', from: 'none', fallback: { from: 'none' } },
      'thread.resolve': (params: { profile?: string; model?: string; thinking?: string }) => {
        if (!params.profile && folderPinned) {
          return {
            profile: { name: 'my-claude', scope: 'user', dir: '/u/my-claude' },
            profileFrom: 'project',
            agent: 'claude-agent',
            agentTitle: 'Claude Agent',
            model: params.model ?? 'claude-agent/opus',
            modelFrom: params.model ? 'explicit' : 'machine',
            thinking: params.thinking ?? 'high',
            available: true,
          }
        }
        const model = params.model ?? 'claude-agent/opus'
        const isAgy = model.startsWith('antigravity-agent/')
        const isNative = model.startsWith('anthropic/')
        if (params.profile === 'my-claude') {
          return {
            profile: { name: 'my-claude', scope: 'user', dir: '/u/my-claude' },
            profileFrom: 'explicit',
            agent: 'claude-agent',
            agentTitle: 'Claude Agent',
            model: isAgy || isNative ? 'claude-agent/opus' : model,
            modelFrom: params.model ? 'explicit' : 'machine',
            thinking: params.thinking ?? 'high',
            available: true,
          }
        }
        if (params.profile === 'lead') {
          return {
            profile: { name: 'lead', scope: 'app', dir: '/app/lead' },
            profileFrom: 'explicit',
            agent: isAgy ? 'antigravity-agent' : isNative ? undefined : 'claude-agent',
            agentTitle: isAgy ? 'Antigravity' : isNative ? 'Superego' : 'Claude Agent',
            model,
            modelFrom: params.model ? 'explicit' : 'machine',
            thinking: params.thinking ?? 'high',
            flexibleRole: true,
            available: true,
          }
        }
        if (isNative) {
          return {
            profileFrom: 'none',
            agentTitle: 'Superego',
            model,
            modelFrom: 'explicit',
            thinking: params.thinking ?? 'high',
            available: true,
          }
        }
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
        return testThread({ id: `created-${started.length}`, cwd: '/tmp/work' })
      },
    },
  })

  const openModelMenu = async () => {
    $('.new-thread [aria-label="Model"]')!.click()
    await ui!.until(() => $$('.model-picker__item').length > 0, 'model picker open')
  }
  const headings = () => $$('.model-picker__heading-title').map((el) => el.textContent)

  ui = await mountUi({ window: true, machines: [machine] })
  await ui.key('mod+n')
  await ui.until(() => runs().startsWith('Claude Agent') && model().includes('Opus'), 'implicit Claude default resolved')

  // First click on implicit kind profile: Favourites, Claude Agent, and Antigravity are all shown.
  await openModelMenu()
  expect(headings()).toEqual(['Favourites', 'Claude Agent', 'Antigravity'])
  // Pick another model on the implicit profile (Sonnet): still does NOT lock the picker.
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  await ui.until(() => runs().startsWith('Claude Agent') && model().includes('Sonnet'), 'Sonnet resolved')
  await openModelMenu()
  expect(headings()).toEqual(['Favourites', 'Claude Agent', 'Antigravity'])

  // Switch to Antigravity from the still-open choices and start: model is sent to thread.start without pinning profile.
  $$('.model-picker__item').find((el) => el.textContent === 'Gemini 2.5 Pro')!.click()
  await ui.until(() => runs().startsWith('Antigravity') && model().includes('Gemini 2.5 Pro'), 'Antigravity resolved')
  await ui.type('.new-thread [aria-label="Prompt"]', 'Use Antigravity')
  await ui.key('mod+enter')
  await ui.until(() => started.length === 1, 'started on Antigravity')
  expect(started[0]).toMatchObject({ model: 'antigravity-agent/gemini-2.5-pro', prompt: 'Use Antigravity' })
  expect(started[0]).not.toHaveProperty('profile')

  // Reopen New thread: switch to a native favourite and verify it is sent to thread.start.
  await ui.key('mod+n')
  await ui.until(() => runs().startsWith('Claude Agent') && model().includes('Opus'), 'reopened with default')
  await openModelMenu()
  $$('.model-picker__item').find((el) => el.textContent?.includes('Claude Sonnet 4'))!.click()
  await ui.until(() => runs().startsWith('Superego') && model().includes('Claude Sonnet 4'), 'native model resolved')
  await ui.type('.new-thread [aria-label="Prompt"]', 'Use native')
  await ui.key('mod+enter')
  await ui.until(() => started.length === 2, 'started on native')
  expect(started[1]).toMatchObject({ model: 'anthropic/claude-sonnet-4', prompt: 'Use native' })
  expect(started[1]).not.toHaveProperty('profile')

  // Explicit pin (my-claude) locks ModelPicker to Claude Agent only; Lead keeps all choices open.
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__disclosure')), 'reopened for pin checks')
  $('.new-thread__disclosure')!.click()
  await ui.until(() => Boolean($('.new-thread select[aria-label="Profile"]')), 'Advanced open')
  const profileSelect = $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!
  const view = profileSelect.ownerDocument.defaultView as unknown as typeof globalThis
  profileSelect.value = 'my-claude'
  profileSelect.dispatchEvent(new view.Event('change', { bubbles: true }))
  await ui.until(() => runs().startsWith('my-claude on Claude Agent'), 'explicit pin resolved')
  await openModelMenu()
  expect(headings()).toEqual(['Claude Agent'])
  await ui.key('escape')

  profileSelect.value = 'lead'
  profileSelect.dispatchEvent(new view.Event('change', { bubbles: true }))
  await ui.until(() => runs().startsWith('Lead on Claude Agent'), 'Lead resolved')
  await openModelMenu()
  expect(headings()).toEqual(['Favourites', 'Claude Agent', 'Antigravity'])
  await ui.key('escape')
  await ui.key('escape')
  await ui.until(() => !$('.new-thread'), 'closed')

  // Folder pin (profileFrom: 'project') locks ModelPicker to that pinned kind.
  folderPinned = true
  await ui.key('mod+n')
  await ui.until(() => runs().startsWith('Claude Agent') && model().includes('Opus'), 'folder pin resolved')
  await openModelMenu()
  expect(headings()).toEqual(['Claude Agent'])
  await ui.key('escape')
  await ui.key('escape')
  await ui.until(() => !$('.new-thread'), 'closed after folder pin')

  // Legacy daemon (no thread.resolve): first click offers all models, and picking a vendor model still sends its kind profile.
  await ui.unmount()
  const legacyStarted: Record<string, unknown>[] = []
  const legacyMachine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [
        { name: 'claude', scope: 'user', dir: '/u/claude', allowed: true, agent: 'claude-agent' },
        { name: 'antigravity', scope: 'user', dir: '/u/antigravity', allowed: true, agent: 'antigravity-agent' },
      ],
      'profile.default': () => ({ root: '/tmp/work', from: 'none', fallback: { from: 'none' } }),
      'thread.start': (params: Record<string, unknown>) => {
        legacyStarted.push(params)
        return testThread({ id: 'legacy-1', cwd: '/tmp/work' })
      },
    },
  })
  ui = await mountUi({ window: true, machines: [legacyMachine] })
  await ui.key('mod+n')
  await ui.until(() => $('.new-thread [aria-label="Model"]')?.textContent?.includes('Opus') === true, 'legacy default shown')
  await openModelMenu()
  expect(headings()).toEqual(['Favourites', 'Claude Agent', 'Antigravity'])
  $$('.model-picker__item').find((el) => el.textContent === 'Gemini 2.5 Pro')!.click()
  await ui.until(() => $('.new-thread [aria-label="Model"]')?.textContent?.includes('Gemini 2.5 Pro') === true, 'legacy Antigravity picked')
  await ui.type('.new-thread [aria-label="Prompt"]', 'Legacy start')
  await ui.key('mod+enter')
  await ui.until(() => legacyStarted.length === 1, 'legacy started')
  expect(legacyStarted[0]).toMatchObject({ profile: 'antigravity', model: 'antigravity-agent/gemini-2.5-pro', prompt: 'Legacy start' })
})

it('keeps the profile, thinking and a worktree under Advanced: shut at their defaults, opened by ⌃5 and ⌃7, open while one isn’t its default, else as it was left', async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [{ value: 'openai/astra', label: 'GPT-6.3 Astra', group: 'OpenAI', thinking: ['low', 'medium', 'high'] }],
    default: { model: 'openai/astra', thinking: 'medium' },
  }
  const started: Record<string, unknown>[] = []
  const machine = fakeMachine({
    features: [...FEATURES], extensions: ['worktrees'],
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [{ name: 'lead', scope: 'app', dir: '/app/lead', allowed: true }, { name: 'scout', scope: 'user', dir: '/u/scout', allowed: true }],
      'profile.default': () => ({ root: '/tmp/work', profile: 'lead', from: 'user', fallback: { from: 'none' } }),
      'thread.resolve': (params: { profile?: string; thinking?: string }) => ({
        profile: { name: params.profile ?? 'lead', scope: 'app', dir: '/app/lead' }, profileFrom: params.profile ? 'explicit' : 'user',
        agentTitle: "Superego's own agent", model: 'openai/astra', modelFrom: 'machine', thinking: params.thinking ?? 'medium', available: true,
      }),
      'thread.start': (params: Record<string, unknown>) => {
        started.push(params)
        return testThread({ id: `created-${started.length}`, cwd: '/tmp/work' })
      },
    },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [worktrees] })
  const open = () => $('.new-thread__advanced')!.hasAttribute('data-open')
  const reopen = async () => {
    await ui!.key('escape')
    await ui!.until(() => !$('.new-thread'), 'closed')
    await ui!.key('mod+n')
    await ui!.until(() => runs() === "Superego's own agent · OpenAI" && model() === 'Default · GPT-6.3 Astra', 'the dialog, resolved')
  }
  const pick = (label: string, value: string) => {
    const select = $<HTMLSelectElement>(`.new-thread select[aria-label="${label}"]`)!
    select.value = value
    select.dispatchEvent(new (select.ownerDocument.defaultView as unknown as typeof globalThis).Event('change', { bubbles: true }))
  }
  await ui.key('mod+n')
  await ui.until(() => runs() === "Superego's own agent · OpenAI" && model() === 'Default · GPT-6.3 Astra', 'the dialog, resolved')

  // At their defaults it's shut: no profile, thinking or worktree drawn.
  expect(open()).toBe(false)
  expect($('.new-thread__disclosure')!.getAttribute('aria-expanded')).toBe('false')
  expect($('.new-thread [aria-label="Profile"]') ?? $('.new-thread [aria-label="Thinking"]') ?? $('.new-thread .worktrees-check')).toBeNull()

  // ⌃5 opens it on the profile; ⌃7, shut again, on the thinking.
  await ui.key('choice+5')
  expect(open()).toBe(true)
  expect(focused()).toBe('Profile')
  expect($('.new-thread .worktrees-check')).toBeTruthy()
  // Shut by a click (which takes the focus, as a button pressed does).
  $('.new-thread__disclosure')!.focus()
  $('.new-thread__disclosure')!.click()
  await ui.until(() => !open(), 'shut by a click')
  await ui.key('choice+7')
  expect(open()).toBe(true)
  expect(focused()).toBe('Thinking')
  // Opened by its key only, it isn't kept open: shut next time.
  await reopen()
  expect(open()).toBe(false)

  // A profile other than the default holds it open (Advanced can't be shut), and so it opens with it.
  await ui.key('choice+5')
  pick('Profile', 'scout')
  await ui.until(() => runs() === "Superego's own agent · OpenAI" && $<HTMLButtonElement>('.new-thread__disclosure')!.disabled, 'held open by the profile')
  pick('Profile', '')
  await ui.until(() => !$<HTMLButtonElement>('.new-thread__disclosure')!.disabled, 'the profile back at its default')
  // So does thinking other than the default…
  await ui.until(() => $<HTMLSelectElement>('.new-thread select[aria-label="Thinking"]')?.disabled === false, 'the thinking offered')
  pick('Thinking', 'high')
  await ui.until(() => $<HTMLButtonElement>('.new-thread__disclosure')!.disabled, 'held open by the thinking')
  pick('Thinking', '')
  await ui.until(() => !$<HTMLButtonElement>('.new-thread__disclosure')!.disabled, 'the thinking back at its default')
  // …and a worktree ticked, sent as it starts.
  $<HTMLInputElement>('.new-thread .worktrees-check input')!.click()
  await ui.until(() => $<HTMLButtonElement>('.new-thread__disclosure')!.disabled, 'held open by the worktree')
  $<HTMLButtonElement>('.new-thread__disclosure')!.click()
  expect(open()).toBe(true)
  await ui.key('mod+enter')
  await ui.until(() => started.length === 1, 'started')
  expect(started[0]).toMatchObject({ options: { worktrees: true } })

  // Left open by a click, it's open next time, and shut by one, shut.
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__disclosure')), 'the dialog')
  expect(open()).toBe(false)
  $('.new-thread__disclosure')!.click()
  await ui.until(open, 'opened by a click')
  expect(localStorage.getItem('superego.newThread.advanced')).toBe('true')
  await reopen()
  expect(open()).toBe(true)
  $('.new-thread__disclosure')!.click()
  await reopen()
  expect(open()).toBe(false)
})

it('opens Advanced by itself beside a thread in a worktree of its own: the new one starts in one too', async () => {
  localStorage.clear()
  const treed = testThread({ id: 'treed', cwd: '/tmp/work', facts: { worktrees: { path: '/w/treed', branch: 'superego/treed', root: '/tmp/work' } } })
  const machine = fakeMachine({ features: [...FEATURES], extensions: ['worktrees'], threads: [treed] })
  ui = await mountUi({ window: true, machines: [machine], extensions: [worktrees], select: { thread: 'treed' } })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread .worktrees-check')), 'Advanced open')
  expect($<HTMLInputElement>('.new-thread .worktrees-check input')!.checked).toBe(true)
  expect($<HTMLButtonElement>('.new-thread__disclosure')!.disabled).toBe(true)
  expect(localStorage.getItem('superego.newThread.advanced')).toBeNull()
})

it('preserves compatible vendor models when picking a user/project profile with multi-runtime agents and strictly filters the model picker', async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: ['low', 'high'] }],
    favourites: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic' }],
    agents: [
      { kind: 'claude-agent', title: 'Claude Agent', description: 'Claude', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: ['high'] }] },
      { kind: 'antigravity-agent', title: 'Antigravity', description: 'Agy', profile: 'antigravity', models: [{ value: 'antigravity-agent/gemini-pro', label: 'Gemini Pro', thinking: ['high'] }] },
      { kind: 'other-agent', title: 'Other Agent', description: 'Other', profile: 'other', models: [{ value: 'other-agent/big', label: 'Big', thinking: [] }] },
    ],
    default: { model: 'antigravity-agent/gemini-pro', thinking: 'high' },
  }
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [
        { name: 'lead', scope: 'user', dir: '/u/lead', allowed: true, agents: ['superego', 'claude-agent', 'antigravity-agent'] },
        { name: 'vendors-only', scope: 'user', dir: '/u/vendors', allowed: true, agents: ['claude-agent', 'antigravity-agent'] },
        { name: 'native-only', scope: 'user', dir: '/u/native', allowed: true, agents: ['superego'] },
      ],
      'profile.default': () => ({ root: '/tmp/work', from: 'none', fallback: { from: 'none' } }),
      'thread.resolve': (params: { profile?: string; model?: string }) => {
        const model = params.model ?? (params.profile === 'native-only' ? 'anthropic/claude-sonnet-4' : 'antigravity-agent/gemini-pro')
        const kind = model.startsWith('claude-agent/') ? 'claude-agent' : model.startsWith('antigravity-agent/') ? 'antigravity-agent' : undefined
        const flex = params.profile === 'lead' || params.profile === 'vendors-only'
        return {
          ...(params.profile ? { profile: { name: params.profile, scope: 'user' as const, dir: `/u/${params.profile}` } } : {}),
          profileFrom: params.profile ? 'explicit' as const : 'kind' as const,
          ...(kind ? { agent: kind } : {}),
          agentTitle: kind === 'claude-agent' ? 'Claude Agent' : kind === 'antigravity-agent' ? 'Antigravity' : 'Superego',
          model,
          modelFrom: params.model ? 'explicit' as const : 'machine' as const,
          ...(flex ? { flexibleRole: true as const } : {}),
          available: true,
        }
      },
    },
  })

  ui = await mountUi({ window: true, machines: [machine] })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread [aria-label="Model"]')), 'dialog open')
  $('.new-thread__disclosure')!.click()
  await ui.until(() => Boolean($('.new-thread select[aria-label="Profile"]')), 'Advanced open')

  const openModelMenu = async () => {
    $('.new-thread [aria-label="Model"]')!.click()
    await ui!.until(() => $$('.model-picker__item').length > 0, 'model picker open')
  }
  const headings = () => $$('.model-picker__heading-title').map((el) => el.textContent)
  const selectProfile = (value: string) => {
    const el = $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!
    const view = el.ownerDocument.defaultView as unknown as typeof globalThis
    el.value = value
    el.dispatchEvent(new view.Event('change', { bubbles: true }))
  }

  // Explicitly pick Antigravity, then switch to user-scoped `lead` (extending app:lead): model stays intact and incompatible Other Agent is hidden.
  await openModelMenu()
  $$('.model-picker__item').find((el) => el.textContent === 'Gemini Pro')!.click()
  await ui.until(() => model() === 'Antigravity · Gemini Pro', 'Gemini Pro picked')
  selectProfile('lead')
  await ui.until(() => runs().startsWith('Lead on Antigravity'), 'user lead kept Antigravity')
  expect(model()).toBe('Antigravity · Gemini Pro')
  await openModelMenu()
  expect(headings()).toEqual(['Favourites', 'Claude Agent', 'Antigravity'])
  await ui.key('escape')

  // Switch to `vendors-only`: keeps Antigravity and hides native Favourites/Anthropic + Other Agent.
  selectProfile('vendors-only')
  await ui.until(() => runs().startsWith('vendors-only on Antigravity'), 'vendors-only resolved')
  expect(model()).toBe('Antigravity · Gemini Pro')
  await openModelMenu()
  expect(headings()).toEqual(['Claude Agent', 'Antigravity'])
  await ui.key('escape')

  // Switch to `native-only`: clears incompatible Antigravity model and hides all external agents.
  selectProfile('native-only')
  await ui.until(() => runs().startsWith('Superego'), 'native-only resolved')
  expect(model()).toBe('Default · Claude Sonnet 4')
  await openModelMenu()
  expect(headings()).toEqual(['Favourites'])
})

it("offers every kind's models where a profile's agents aren't known (an older daemon), and beside a default that isn't picked", async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: [] }],
    agents: [{ kind: 'claude-agent', title: 'Claude Agent', description: 'Claude', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: [] }] }],
    default: { model: 'anthropic/claude-sonnet-4', thinking: null },
  }
  const started: Record<string, unknown>[] = []
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => catalog,
      'profile.list': () => [
        { name: 'default', scope: 'user', dir: '/u/default', allowed: true, agents: ['superego'] },
        { name: 'older', scope: 'user', dir: '/u/older', allowed: true },
      ],
      'profile.default': () => ({ root: '/tmp/work', profile: 'default', from: 'user', fallback: { profile: 'default', from: 'user' } }),
      'thread.resolve': ({ profile, model }: { profile?: string; model?: string }) => {
        const claude = model?.startsWith('claude-agent/')
        const name = profile ?? (claude ? 'claude' : 'default')
        return {
          profile: { name, scope: 'user' as const, dir: `/u/${name}` }, profileFrom: profile ? 'explicit' as const : claude ? 'kind' as const : 'user' as const,
          ...(claude ? { agent: 'claude-agent' } : {}), agentTitle: claude ? 'Claude Agent' : 'Superego',
          model: model ?? 'anthropic/claude-sonnet-4', modelFrom: model ? 'explicit' as const : 'machine' as const, available: true,
        }
      },
      'thread.start': (params: Record<string, unknown>) => { started.push(params); return testThread({ id: 'made', cwd: '/tmp/work' }) },
    },
  })
  ui = await mountUi({ window: true, machines: [machine] })
  await ui.key('mod+n')
  await ui.until(() => runs().startsWith('Superego'), 'default resolved')
  $('.new-thread__disclosure')!.click()
  await ui.until(() => Boolean($('.new-thread select[aria-label="Profile"]')), 'Advanced open')
  const offered = async () => {
    $('.new-thread [aria-label="Model"]')!.click()
    await ui!.until(() => $$('.model-picker__item').length > 0, 'model picker open')
    return $$('.model-picker__item').map((el) => el.textContent)
  }
  const select = async (value: string) => {
    const el = $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!
    const view = el.ownerDocument.defaultView as unknown as typeof globalThis
    el.value = value
    el.dispatchEvent(new view.Event('change', { bubbles: true }))
    await ui!.until(() => $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!.value === value, `${value} picked`)
  }
  await select('older')
  expect(await offered()).toContain('Sonnet')
  await ui.key('escape')
  await select('')
  expect(await offered()).toContain('Sonnet')
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  await ui.until(() => runs().startsWith('Claude Agent'), "on Claude Agent's own profile")
  await ui.type('.new-thread [aria-label="Prompt"]', 'Go')
  $$('.new-thread__foot button').find((b) => b.textContent?.startsWith('Start'))!.click()
  await ui.until(() => started.length === 1, 'started')
  expect(started[0]).toMatchObject({ model: 'claude-agent/sonnet' })
  expect(started[0]).not.toHaveProperty('profile')
})

it('keeps the picked model with a profile not loaded yet until it says what it runs on, then only where it fits', async () => {
  localStorage.clear()
  const catalog: ModelCatalog = {
    models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: [] }],
    agents: [
      { kind: 'claude-agent', title: 'Claude Agent', description: 'Claude', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: [] }] },
      { kind: 'other-agent', title: 'Other Agent', description: 'Other', profile: 'other', models: [{ value: 'other-agent/big', label: 'Big', thinking: [] }] },
    ],
    default: { model: 'anthropic/claude-sonnet-4', thinking: null },
  }
  const runsOn: Record<string, string[]> = { lead: ['superego', 'claude-agent'], coder: ['superego'] }
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => catalog,
      // As a machine lists profiles no thread has loaded since it started: what they run on isn't known.
      'profile.list': () => Object.keys(runsOn).map((name) => ({ name, scope: 'user', dir: `/u/${name}`, allowed: true })),
      'profile.default': () => ({ root: '/tmp/work', from: 'none', fallback: { from: 'none' } }),
      'thread.resolve': ({ profile, model = 'anthropic/claude-sonnet-4' }: { profile?: string; model?: string }) => {
        const agents = profile ? runsOn[profile]! : undefined
        const kind = model.startsWith('claude-agent/') ? 'claude-agent' : 'superego'
        if (agents && !agents.includes(kind)) {
          return { profileFrom: 'explicit' as const, agentTitle: 'Superego', agents, modelFrom: 'explicit' as const, available: false, unavailable: { kind: 'invalid', message: `Not on ${kind}` } }
        }
        return {
          ...(profile ? { profile: { name: profile, scope: 'user' as const, dir: `/u/${profile}` } } : {}), profileFrom: profile ? 'explicit' as const : 'none' as const,
          ...(kind === 'claude-agent' ? { agent: kind } : {}), agentTitle: kind === 'claude-agent' ? 'Claude Agent' : 'Superego',
          ...(agents ? { agents } : {}), model, modelFrom: 'explicit' as const, ...(agents && agents.length > 1 ? { flexibleRole: true as const } : {}), available: true,
        }
      },
    },
  })
  ui = await mountUi({ window: true, machines: [machine] })
  await ui.key('mod+n')
  await ui.until(() => runs().startsWith('Superego'), 'resolved')
  $('.new-thread__disclosure')!.click()
  await ui.until(() => Boolean($('.new-thread select[aria-label="Profile"]')), 'Advanced open')
  const openMenu = async () => {
    $('.new-thread [aria-label="Model"]')!.click()
    await ui!.until(() => $$('.model-picker__item').length > 0, 'model picker open')
    return $$('.model-picker__item').map((el) => el.textContent)
  }
  const select = (value: string) => {
    const el = $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!
    const view = el.ownerDocument.defaultView as unknown as typeof globalThis
    el.value = value
    el.dispatchEvent(new view.Event('change', { bubbles: true }))
  }
  await openMenu()
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  await ui.until(() => runs().startsWith('Claude Agent'), 'Sonnet picked')

  select('lead')
  await ui.until(() => runs().startsWith('Lead on Claude Agent'), 'lead kept Sonnet')
  expect(await openMenu()).toEqual(expect.arrayContaining(['Sonnet', 'Claude Sonnet 4']))
  expect($$('.model-picker__item').map((el) => el.textContent)).not.toContain('Big')
  await ui.key('escape')

  select('coder')
  await ui.until(() => runs().startsWith('Superego'), 'coder on its own agent')
  expect(model()).toBe('Default · Claude Sonnet 4')
  expect(await openMenu()).not.toContain('Sonnet')
})

it.each([
  ['without thread.resolve', undefined],
  ['whose thread.resolve doesn’t say what a profile runs on', () => ({ profileFrom: 'explicit', agentTitle: 'Superego', modelFrom: 'explicit', available: false, unavailable: { kind: 'invalid', message: 'The coder profile runs on Superego' } })],
])('keeps the picked model with a profile an older daemon can’t say the agents of (%s)', async (_, resolve) => {
  localStorage.clear()
  const machine = fakeMachine({
    id: 'local',
    features: [...FEATURES],
    methods: {
      'agent.models': () => ({
        models: [{ value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', group: 'Anthropic', thinking: [] }],
        agents: [{ kind: 'claude-agent', title: 'Claude Agent', description: 'Claude', profile: 'claude', models: [{ value: 'claude-agent/sonnet', label: 'Sonnet', thinking: [] }] }],
        default: { model: 'claude-agent/sonnet', thinking: null },
      }),
      'profile.list': () => [{ name: 'claude', scope: 'user', dir: '/u/claude', allowed: true, agent: 'claude-agent' }, { name: 'coder', scope: 'user', dir: '/u/coder', allowed: true }],
      'profile.default': () => ({ root: '/tmp/work', from: 'none', fallback: { from: 'none' } }),
      ...(resolve ? { 'thread.resolve': resolve } : {}),
    },
  })
  ui = await mountUi({ window: true, machines: [machine] })
  await ui.key('mod+n')
  await ui.until(() => model() !== '' && model() !== 'Loading…', 'the models')
  $('.new-thread [aria-label="Model"]')!.click()
  await ui.until(() => $$('.model-picker__item').some((el) => el.textContent === 'Sonnet'), 'Sonnet offered')
  $$('.model-picker__item').find((el) => el.textContent === 'Sonnet')!.click()
  if (!$('.new-thread select[aria-label="Profile"]')) $('.new-thread__disclosure')!.click()
  await ui.until(() => Boolean($('.new-thread select[aria-label="Profile"]')), 'Advanced open')
  const el = $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!
  el.value = 'coder'
  el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as typeof globalThis).Event('change', { bubbles: true }))
  await ui.until(() => $<HTMLSelectElement>('.new-thread select[aria-label="Profile"]')!.value === 'coder', 'coder picked')
  // What it would refuse is said, not quietly changed.
  if (resolve) await ui.until(() => $('.new-thread__error')?.textContent?.includes('The coder profile runs on Superego') === true, 'why it can’t start')
  await ui.settle()
  expect(model()).toBe('Claude Agent · Sonnet')
})
