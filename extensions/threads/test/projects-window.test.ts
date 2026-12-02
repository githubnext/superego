// @vitest-environment happy-dom
// Projects in the window, over a real daemon: the Threads headings draw each project's icon (an emoji, a named icon,
// an image its machine sends); New project makes one (Make it a project opens it on the folder), Edit project changes
// its name and icon; a project new to the
// window is `project.created`, `first` once, and an extension shows its own section then (`section.show`,
// `useShell().showSection`); a folder whose repository is a project on another machine is offered to it (Add to …), or
// made a project apart from it, and the window hears either (`project.made`).
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { h, defineUiExtension, useShell, type WindowEvents } from '@superego/app/ui'
import type { Project, ThreadInfo } from '@superego/protocol'
import { daemonMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superego/sdk/testing'
import threads from '../src/ui.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const sidebar = () => $('.app__sidebar')?.getAttribute('data-sidebar')
const heading = (name: string) => $$('.threads-project__head').find((head) => head.querySelector('.threads-project__name')?.firstChild?.textContent === name)

/** A sidebar of its own, shown when the window's machines get their first project; what it heard. */
const heard: WindowEvents['project.created'][] = []
const made: WindowEvents['project.made'][] = []
const probe = defineUiExtension({
  name: 'probe',
  setup(superego) {
    superego.view('probe.list', {
      title: 'Probe', context: 'window', fits: ['sidebar'], default: 'sidebar',
      component: function Probe() {
        const { showSection } = useShell()
        return h('div', { className: 'probe' }, h('p', null, 'the probe'), h('button', { onClick: () => showSection('threads.list') }, 'Back to threads'))
      },
    })
    superego.on('project.made', (event) => { made.push(event) })
    superego.on('project.created', (event) => {
      heard.push(event)
      if (event.first) void superego.dispatch('section.show', { id: 'probe.list' })
    })
  },
})

let dir: string
let daemon: TestDaemon
let ui: TestWindow | undefined
beforeEach(async () => {
  localStorage.clear()
  heard.length = 0
  made.length = 0
  dir = await mkdtemp(join(tmpdir(), 'superego-projects-window-'))
  daemon = await testDaemon({ model: 'echo' })
})
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close(); await rm(dir, { recursive: true, force: true }) })

const folder = async (name: string) => { const path = join(dir, name); await mkdir(path); return path }
const create = (params: Record<string, unknown>) => daemon.call<Project>('action.run', { id: 'project.create', params })

it("draws each project's icon on its heading: an emoji, a named icon, an image from its machine, else a folder", async () => {
  const [fox, rocket, logo, plain] = await Promise.all(['fox', 'rocket', 'logo', 'plain'].map(folder))
  await create({ path: fox!, icon: '🦊' })
  await create({ path: rocket!, icon: 'rocket-launch' })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'
  await create({ path: logo!, image: { name: 'logo.svg', data: Buffer.from(svg).toString('base64') } })
  await create({ path: plain! })
  for (const [path, title] of [[fox, 'F'], [rocket, 'R'], [logo, 'L'], [plain, 'P']] as const) await daemon.call<ThreadInfo>('thread.start', { cwd: path, title })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [threads] })
  await ui.until(() => $$('.threads-project').length === 4, 'the four projects')

  expect(heading('fox')!.querySelector('.threads-project__icon')!.textContent).toBe('🦊')
  await ui.until(() => heading('logo')?.querySelector('.threads-project__icon img')?.getAttribute('src') === `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, "the image, as its machine sent it")
  // The named one is Phosphor's own (loaded as it's drawn), not the folder the plain one has.
  await ui.until(() => {
    const named = heading('rocket')?.querySelector('.threads-project__icon svg')?.innerHTML
    return Boolean(named) && named !== heading('plain')?.querySelector('.threads-project__icon svg')?.innerHTML
  }, 'the rocket drawn')
})

it('makes a project in New project, and from a plain folder with Make it a project, on that folder', async () => {
  const site = await folder('site')
  await daemon.call('thread.start', { cwd: site, title: 'Pricing' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [threads] })
  await ui.until(() => Boolean(heading('site')), 'the folder listed')

  // Its heading's right-click: New project, on the folder; the folder's name unless named.
  heading('site')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  await ui.until(() => $$('[role=menuitem]').some((i) => i.textContent === 'Make it a project…'), 'the menu')
  await ui.window!.click('Make it a project…')
  await ui.until(() => Boolean($('.new-project')), 'New project')
  expect(($('.new-project .folder-field input') as HTMLInputElement).value).toBe(site)
  expect(($('.new-project__identity input') as HTMLInputElement).placeholder).toBe('site')
  await ui.type('#new-project-icon', 'not-an-icon-at-all')
  await ui.until(() => $('.new-project__problem')?.textContent === 'No icon named not-an-icon-at-all', 'an unknown name refused')
  await ui.type('#new-project-icon', '🌱')
  await ui.type('.new-project__identity input', 'Marketing site')
  await ui.window!.click('Create')
  await ui.until(() => !$('.new-project'), 'closed')
  const [made] = await daemon.call<Project[]>('action.run', { id: 'project.list', params: {} })
  expect(made).toMatchObject({ name: 'Marketing site', icon: '🌱', paths: [site] })
  await ui.until(() => heading('Marketing site')?.querySelector('.threads-project__icon')?.textContent === '🌱', 'its heading, named and with its icon')

  // Opened from anywhere (`project.new`), on a folder given; a folder that's a project already is refused, said in it.
  await ui.registry.router.dispatch('project.new', { path: site })
  await ui.until(() => Boolean($('.new-project')), 'New project again')
  await ui.window!.click('Create')
  await ui.until(() => /is project Marketing site's already/.test($('.new-project .new-project__problem')?.textContent ?? ''), 'why not')
})

it("edits a project's name and icon from its heading: prefilled, an unknown icon refused, an image kept or removed", async () => {
  const shop = await folder('shop')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'
  const made = await create({ path: shop, name: 'Shop', image: { name: 'logo.svg', data: Buffer.from(svg).toString('base64') } })
  await daemon.call('thread.start', { cwd: shop, title: 'Checkout' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [threads] })
  await ui.until(() => Boolean(heading('Shop')), 'the project listed')
  const edit = async (name: string) => {
    heading(name)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    await ui!.until(() => $$('[role=menuitem]').some((i) => i.textContent === 'Edit project…'), 'the menu')
    await ui!.window!.click('Edit project…')
    await ui!.until(() => Boolean($('.edit-project .new-project__identity input')), 'Edit project')
  }

  // Its image is kept as it is, shown by name; removed, the field to type one.
  await edit('Shop')
  expect(($('.edit-project .new-project__identity input') as HTMLInputElement).value).toBe('Shop')
  expect($('.edit-project .new-project__image')?.textContent).toBe('icon.svg')
  await ui.window!.click('Remove image')
  await ui.until(() => Boolean($('#edit-project-icon')), 'the icon field')
  await ui.type('#edit-project-icon', 'not-an-icon-at-all')
  await ui.until(() => $('.edit-project .new-project__problem')?.textContent === 'No icon named not-an-icon-at-all', 'an unknown name refused')
  expect(($$('.edit-project button').find((b) => b.textContent === 'Save') as HTMLButtonElement).disabled).toBe(true)
  await ui.type('#edit-project-icon', '🛒')
  await ui.type('.edit-project .new-project__identity input', 'Storefront')
  await ui.window!.click('Save')
  await ui.until(() => !$('.edit-project'), 'closed')
  const [now] = await daemon.call<Project[]>('action.run', { id: 'project.list', params: {} })
  expect(now).toMatchObject({ id: made.id, name: 'Storefront', icon: '🛒' })
  await ui.until(() => heading('Storefront')?.querySelector('.threads-project__icon')?.textContent === '🛒', 'its heading, renamed with its icon')

  // Opened again: as it is now. The icon cleared: none.
  await edit('Storefront')
  expect(($('#edit-project-icon') as HTMLInputElement).value).toBe('🛒')
  await ui.type('#edit-project-icon', '')
  await ui.window!.click('Save')
  await ui.until(() => !$('.edit-project'), 'closed again')
  const [after] = await daemon.call<Project[]>('action.run', { id: 'project.list', params: {} })
  expect(after!.icon).toBeUndefined()
  expect(after!.name).toBe('Storefront')
})

it('tells extensions of a project new to the window, the first once, and they show their own section', async () => {
  const [one, two, three] = await Promise.all(['one', 'two', 'three'].map(folder))
  ui = await mountUi({ window: true, machines: [daemon], extensions: [threads, probe] })
  await ui.until(() => sidebar() === 'threads.list', 'Threads shown')

  await create({ path: one!, icon: '🦊' })
  await ui.until(() => heard.length === 1, 'the first project heard')
  expect(heard[0]).toMatchObject({ machine: 'local', first: true, project: { name: 'one', icon: '🦊' } })
  await ui.until(() => sidebar() === 'probe.list', "the probe's section shown")

  // Back to Threads (`useShell().showSection`), and another: not the first, so it stays.
  await ui.window!.click('Back to threads')
  await ui.until(() => sidebar() === 'threads.list', 'Threads again')
  // A project found by its repository's file is new too.
  await mkdir(join(two!, '.superego'))
  await writeFile(join(two!, '.superego', 'project.json'), JSON.stringify({ id: 'two-team', name: 'Two' }))
  await daemon.call('thread.start', { cwd: two, title: 'In two' })
  await ui.until(() => heard.length === 2, 'the found one heard')
  expect(heard[1]).toMatchObject({ first: false, project: { id: 'two-team', name: 'Two' } })
  expect(sidebar()).toBe('threads.list')

  // Not again once they're all gone: the app remembers (every window's record).
  for (const project of await daemon.call<Project[]>('action.run', { id: 'project.list', params: {} })) await daemon.call('action.run', { id: 'project.remove', params: { id: project.id } })
  expect(localStorage.getItem('superego.projects.had')).toBe('true')
  await create({ path: three! })
  await ui.until(() => heard.length === 3, 'the third heard')
  expect(heard[2]!.first).toBe(false)

  // A section the window hasn't is refused, saying so.
  await expect(ui.registry.router.dispatch('section.show', { id: 'nope.list' })).rejects.toThrow(/nope.list isn't a section in this window/)
})

it("offers a folder whose repository is another machine's project to it, or makes it a project apart", async () => {
  const box = await testDaemon({ model: 'echo' })
  try {
    const checkout = async (name: string) => {
      const path = await folder(name)
      execFileSync('git', ['init', '-q', path])
      execFileSync('git', ['-C', path, 'remote', 'add', 'origin', 'git@github.com:acme/acme.git'])
      return path
    }
    const theirs = await checkout('box-acme')
    const acme = await box.call<Project>('action.run', { id: 'project.create', params: { path: theirs, name: 'Acme' } })
    const here = await checkout('acme')
    ui = await mountUi({ window: true, machines: [daemon, daemonMachine(box, 'box', 'workbox')], extensions: [threads, probe] })

    // The same repository on workbox: Add to Acme joins it here, with this folder.
    await ui.registry.router.dispatch('project.new', { machine: 'local', path: here })
    await ui.until(() => Boolean($('.new-project__known')), 'the offer')
    expect($('.new-project__known')?.textContent).toContain('Acme is already a project on workbox')
    expect($('.new-project__known')?.textContent).toContain('github.com/acme/acme')
    await ui.window!.click('Add to Acme')
    await ui.until(() => !$('.new-project'), 'closed')
    const [joined] = await daemon.call<Project[]>('action.run', { id: 'project.list', params: {} })
    expect(joined).toMatchObject({ id: acme.id, paths: [await realpath(here)] })
    expect(made).toMatchObject([{ machine: 'local', joined: true, project: { id: acme.id } }])

    // Another checkout of it: offered again (here and there now); made a separate project, apart from Acme.
    const other = await checkout('acme-experiments')
    await ui.registry.router.dispatch('project.new', { machine: 'local', path: other })
    await ui.until(() => Boolean($('.new-project__known')), 'the offer again')
    await ui.type('.new-project__identity input', 'Experiments')
    await ui.window!.click('Make a separate project')
    await ui.until(() => !$('.new-project'), 'closed again')
    const records = await daemon.call<{ id: string; name?: string; apart?: string[] }[]>('action.run', { id: 'project.records', params: {} })
    expect(records.find((r) => r.name === 'Experiments')).toMatchObject({ apart: [acme.id] })
    expect(made[1]).toMatchObject({ joined: false, project: { name: 'Experiments' } })
  } finally {
    await ui?.unmount(); ui = undefined
    await box.close()
  }
})

it('starts a draft thread with its first message, and shows the thread in its place without an empty frame', async () => {
  const site = await folder('site')
  ui = await mountUi({ window: true, machines: [daemon], extensions: [threads] })
  await ui.registry.router.dispatch('thread.draft', { machine: 'local', cwd: site, title: 'Pricing page' })
  await ui.until(() => Boolean($('.thread-draft')), 'the draft')
  expect($('.thread-draft__title')?.textContent).toBe('Pricing page')
  expect(await daemon.call<ThreadInfo[]>('thread.list', {})).toEqual([])
  // Nothing but the draft or the thread in the main area from here on.
  let empty = false
  const watch = new MutationObserver(() => { if ($('.app__main .app__empty')) empty = true })
  watch.observe(document.body, { childList: true, subtree: true })
  await ui.type('.thread-draft textarea', 'Draft the pricing copy')
  await ui.key('enter')
  await ui.until(() => !$('.thread-draft') && $('.app__titlebar .titlebar__title')?.textContent?.includes('Pricing page') === true, 'the thread in its place')
  watch.disconnect()
  expect(empty).toBe(false)
  const [started] = await daemon.call<ThreadInfo[]>('thread.list', {})
  expect(started).toMatchObject({ title: 'Pricing page', cwd: site })
})
