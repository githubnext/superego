// @vitest-environment happy-dom
// A project cloned onto another machine over two real daemons: this computer's project, its repository a bare one on
// disk, onto a box that hasn't got it. From the sidebar's Clone to, Edit project's Machines and New thread's +: the
// folder the box suggests, cloned there and joined as the same project (its id, name and icon), the box's projects
// folder remembered; a checkout of it there already attached as it is; anything else there refused until moved from.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MACHINE_PROJECTS_DIR, type Project, type ProjectRecord } from '@superegotools/protocol'
import { daemonMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

let dir: string
let home: string
let bare: string
let local: TestDaemon
let box: TestDaemon
let ui: TestWindow | undefined
let widgets: Project
const was = process.env.HOME
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'pipe' })

beforeEach(async () => {
  localStorage.clear()
  dir = await realpath(await mkdtemp(join(tmpdir(), 'superego-clone-project-')))
  // Both daemons run in this process: one home folder, where the box's clones go while it has no projects of its own.
  home = join(dir, 'home')
  await mkdir(home)
  process.env.HOME = home
  // The repository: a commit, pushed to a bare one (the origin), and this computer's checkout of it.
  const work = join(dir, 'work')
  git('init', '-q', work)
  await writeFile(join(work, 'README.md'), '# Widgets\n')
  git('-C', work, 'add', '.')
  git('-C', work, 'commit', '-q', '-m', 'First')
  bare = join(dir, 'remotes', 'widgets.git')
  git('clone', '-q', '--bare', work, bare)
  const checkout = join(dir, 'local', 'widgets')
  git('clone', '-q', bare, checkout)
  local = await testDaemon({ model: 'echo' })
  box = await testDaemon({ model: 'echo' })
  widgets = await local.call<Project>('action.run', { id: 'project.create', params: { path: checkout, name: 'Widgets', icon: '🧩' } })
})
afterEach(async () => {
  await ui?.unmount(); ui = undefined
  await Promise.all([local.close(), box.close()])
  process.env.HOME = was
  await rm(dir, { recursive: true, force: true })
})

const mount = async () => {
  ui = await mountUi({ window: true, machines: [local, daemonMachine(box, 'box')] })
  await ui.until(() => Boolean($(`.psb-row[data-project="${widgets.id}"]`)), 'the project listed')
}
const boxProjects = () => box.call<Project[]>('action.run', { id: 'project.list', params: {} })
const boxSetting = async (key: string) => (await box.call<{ value: { values: Record<string, unknown> } }>('settings.watch', {})).value.values[key]
const dialog = () => $('.clone-project')
const folder = () => $<HTMLInputElement>('.clone-project [aria-label="Folder"]')
/** The dialog's primary button: Clone, Attach, or what it says while busy. */
const primary = () => $<HTMLButtonElement>('.clone-project .superego-button--primary')
const menuItem = (text: string) => $$('.superego-menu .superego-menu__item').find((i) => i.textContent?.trim() === text)
const rightClick = (el: Element) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
/** Clone to box, from the project's right-click in the sidebar. */
const fromSidebar = async () => {
  rightClick($(`.psb-row[data-project="${widgets.id}"]`)!)
  await ui!.until(() => Boolean(menuItem('Clone to box…')), 'Clone to box… in its menu')
  menuItem('Clone to box…')!.click()
  await ui!.until(() => Boolean(dialog()), 'the dialog')
}

it("clones a project onto another machine from the sidebar, as the same project, and remembers that machine's projects folder", async () => {
  await mount()
  await fromSidebar()
  expect(dialog()!.getAttribute('aria-label')).toBe('Clone Widgets to box')
  await ui!.until(() => folder()?.value === join(home, 'widgets'), 'the folder the box suggests')
  expect(dialog()!.textContent).toContain(`From ${bare}`)
  expect(primary()!.textContent).toBe('Clone')
  expect(primary()!.disabled).toBe(false)
  // The box has no projects folder set: the one it went to is offered, ticked.
  const remember = $<HTMLInputElement>('.clone-project__remember input')!
  expect(remember.checked).toBe(true)
  expect($('.clone-project__remember')!.textContent).toBe(`Remember ${home} as box's projects folder`)

  primary()!.click()
  await ui!.until(() => !dialog(), 'cloned, the dialog closed')
  const cloned = (await boxProjects()).find((p) => p.id === widgets.id)
  expect(cloned).toMatchObject({ id: widgets.id, name: 'Widgets', icon: '🧩', paths: [join(home, 'widgets')] })
  expect(readFileSync(join(home, 'widgets', 'README.md'), 'utf8')).toBe('# Widgets\n')
  expect(await boxSetting(MACHINE_PROJECTS_DIR)).toBe(home)

  // On both machines now: nothing left to clone it onto.
  await ui!.until(() => $$(`.psb-row[data-project="${widgets.id}"]`).length === 1 && Boolean($('.psb-project')), 'still one row')
  rightClick($(`.psb-row[data-project="${widgets.id}"]`)!)
  await ui!.until(() => Boolean(menuItem('Edit project…')), 'its menu again')
  expect($$('.superego-menu .superego-menu__item').some((i) => i.textContent?.startsWith('Clone to'))).toBe(false)
})

it('attaches a checkout that is there already instead of cloning it again, from Edit project', async () => {
  // The box has a checkout of it already, where it'd be cloned, with work of its own in it.
  const there = join(home, 'widgets')
  git('clone', '-q', bare, there)
  await writeFile(join(there, 'notes.txt'), 'mine\n')
  await mount()
  await ui!.dispatch('project.edit', { machine: 'local', id: widgets.id })
  await ui!.until(() => $$('.edit-project__machine').length === 2, "Edit project's machines")
  const rows = () => $$('.edit-project__machine').map((row) => [row.dataset.machine, row.textContent])
  expect(rows()).toEqual([['local', `local${join(dir, 'local', 'widgets')}`], ['box', 'boxNot here yetClone…']])
  await ui!.window!.click('Clone…')
  await ui!.until(() => primary()?.textContent === 'Attach', 'Attach, for the checkout there')
  expect(dialog()!.getAttribute('aria-label')).toBe('Add Widgets to box')
  expect($('.clone-project__note')!.textContent).toBe('Already cloned here — will attach the existing folder instead of cloning.')

  primary()!.click()
  await ui!.until(() => !dialog(), 'attached')
  expect((await boxProjects()).find((p) => p.id === widgets.id)?.paths).toEqual([there])
  expect(readFileSync(join(there, 'notes.txt'), 'utf8')).toBe('mine\n')
  // Edit project lists it on the box now, in that folder.
  await ui!.until(() => rows()[1]?.[1] === `box${there}`, 'on the box, in its folder')
  expect($('.edit-project')).not.toBeNull()
})

it('refuses a folder that is something else until another is typed, and remembers where it went', async () => {
  await mkdir(join(home, 'widgets'))
  await writeFile(join(home, 'widgets', 'other.txt'), 'not widgets\n')
  await mount()
  await fromSidebar()
  await ui!.until(() => Boolean($('.clone-project [role="alert"]')), 'the conflict')
  expect($('.clone-project [role="alert"]')!.textContent).toBe('A different folder already exists here — pick another path.')
  expect(primary()!.disabled).toBe(true)
  expect($('.clone-project__remember')).toBeNull()

  // Another folder: free, and its parent offered as the box's projects folder.
  const elsewhere = join(home, 'code', 'widgets')
  await ui!.type('.clone-project [aria-label="Folder"]', '~/code/widgets')
  await ui!.until(() => !primary()!.disabled && !$('.clone-project [role="alert"]'), 'free there')
  expect($('.clone-project__remember')!.textContent).toBe(`Remember ${join(home, 'code')} as box's projects folder`)
  // Unticked: cloned there, nothing remembered.
  $<HTMLInputElement>('.clone-project__remember input')!.click()
  primary()!.click()
  await ui!.until(() => !dialog(), 'cloned')
  expect((await boxProjects()).find((p) => p.id === widgets.id)?.paths).toEqual([elsewhere])
  expect(await boxSetting(MACHINE_PROJECTS_DIR)).toBeFalsy()
  expect(readFileSync(join(home, 'widgets', 'other.txt'), 'utf8')).toBe('not widgets\n')
})

it('says there is nothing to clone where the project has no remote', async () => {
  const loose = join(dir, 'loose')
  await mkdir(loose)
  const plain = await local.call<Project>('action.run', { id: 'project.create', params: { path: loose, name: 'Loose' } })
  await mount()
  await ui!.until(() => Boolean($(`.psb-row[data-project="${plain.id}"]`)), 'Loose listed')
  rightClick($(`.psb-row[data-project="${plain.id}"]`)!)
  await ui!.until(() => Boolean(menuItem('Clone to box…')), 'its menu')
  menuItem('Clone to box…')!.click()
  await ui!.until(() => Boolean($('.clone-project [role="status"]')), 'why not')
  expect($('.clone-project [role="status"]')!.textContent).toBe('This project has no git remote to clone. Add a folder on box from New project instead.')
  expect(primary()!.disabled).toBe(true)
})

it("clones from New thread's + beside its machine, and starts there", async () => {
  await mount()
  await ui!.key('mod+n')
  await ui!.until(() => $('.new-thread__path')?.textContent === join(dir, 'local', 'widgets'), 'Widgets, on this computer')
  const plus = () => $<HTMLButtonElement>('.new-thread__clone')
  expect(plus()!.getAttribute('aria-label')).toBe('Clone to box')
  expect(plus()!.textContent).toBe('box')
  plus()!.click()
  await ui!.until(() => folder()?.value === join(home, 'widgets'), 'the clone dialog, its folder')
  primary()!.click()
  await ui!.until(() => !dialog(), 'cloned')

  // New thread on the box now, in the clone; nothing left to clone it onto.
  await ui!.until(() => $('.new-thread__path')?.textContent === join(home, 'widgets'), 'on the box, in its clone')
  expect($$('.new-thread__seat .superego-segmented__item').map((b) => `${b.textContent}${b.hasAttribute('data-pressed') ? '*' : ''}`)).toEqual(['local', 'box*'])
  expect(plus()).toBeNull()
  expect(existsSync(join(home, 'widgets', '.git'))).toBe(true)
  const records = await box.call<ProjectRecord[]>('action.run', { id: 'project.records', params: {} })
  expect(records.find((r) => r.id === widgets.id)?.name).toBe('Widgets')
})
