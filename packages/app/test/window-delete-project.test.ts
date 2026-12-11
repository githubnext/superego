// @vitest-environment happy-dom
// Deleting a project from the sidebar right-click menu (and Edit project): confirmation dialog defaults with folder
// deletion unchecked, confirms without `deleteFolders`, opting in sends `deleteFolders: true`, cleans up sidebar focus,
// and keeps errors visible in the dialog.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { FEATURES, type Project } from '@superegotools/protocol'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const row = (id: string) => $(`.psb [data-project="${id}"]`)
const menuItem = (text: string) => $$('.superego-menu .superego-menu__item').find((i) => i.textContent?.includes(text))

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const project = (id: string, name: string): Project => ({
  id, name, settings: {}, createdAt: 1, updatedAt: 1, paths: [`/dev/${id}`], icon: '🧾',
})

const rightClick = (el: HTMLElement) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))

it('deletes a project from the right-click menu with folder deletion unchecked by default', async () => {
  const calls: { id: string; deleteFolders?: boolean }[] = []
  const m = fakeMachine({
    threads: [testThread({ id: 'loose', title: 'Loose', cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null })],
    features: [...FEATURES],
    values: { projects: [project('acme', 'Acme')] as never },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'profile.ui': () => ({ hash: 'none', entries: [] }),
      'project.remove': (params: { id: string; deleteFolders?: boolean }) => {
        calls.push(params)
        m.setValue('projects', [] as never)
        return null
      },
    },
  })
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'loose' } })
  await ui.until(() => Boolean(row('acme')), 'project row')

  // Focus on project first to verify deletion clears focus.
  rightClick(row('acme')!)
  await ui.until(() => Boolean(menuItem('Focus on project')), 'context menu')
  menuItem('Focus on project')!.click()
  await ui.until(() => Boolean($('.psb-focus')), 'focused')

  // Open Delete project… from the right-click menu.
  rightClick(row('acme')!)
  await ui.until(() => Boolean(menuItem('Delete project…')), 'delete item')
  menuItem('Delete project…')!.click()
  await ui.until(() => Boolean($('.delete-project')), 'delete dialog')

  // Checkbox is unchecked by default, path is shown, warning is hidden.
  const checkbox = $('.delete-project input[type="checkbox"]') as HTMLInputElement
  expect(checkbox).toBeTruthy()
  expect(checkbox.checked).toBe(false)
  expect($('.delete-project__paths')?.textContent).toContain('/dev/acme')
  expect($('.delete-project__warn')).toBeNull()
  const confirm = $('.delete-project .superego-button--danger') as HTMLButtonElement
  expect(confirm.textContent).toBe('Delete project')

  // Confirm without checking the box: `deleteFolders` is not sent.
  confirm.click()
  await ui.until(() => !$('.delete-project'), 'dialog closed')
  expect(calls).toEqual([{ id: 'acme' }])
  expect($('.psb-focus')).toBeNull()
})

it('sends deleteFolders: true when the opt-in checkbox is checked, and keeps errors visible on failure', async () => {
  const calls: { id: string; deleteFolders?: boolean }[] = []
  let fail = true
  const m = fakeMachine({
    threads: [testThread({ id: 'loose', title: 'Loose', cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null })],
    features: [...FEATURES],
    values: { projects: [project('acme', 'Acme')] as never },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'profile.ui': () => ({ hash: 'none', entries: [] }),
      'project.remove': (params: { id: string; deleteFolders?: boolean }) => {
        calls.push(params)
        if (fail) throw new Error("Can't delete /dev/acme: a thread is working in it")
        m.setValue('projects', [] as never)
        return null
      },
    },
  })
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'loose' } })
  await ui.until(() => Boolean(row('acme')), 'project row')

  rightClick(row('acme')!)
  await ui.until(() => Boolean(menuItem('Delete project…')), 'delete item')
  menuItem('Delete project…')!.click()
  await ui.until(() => Boolean($('.delete-project')), 'delete dialog')

  const checkbox = $('.delete-project input[type="checkbox"]') as HTMLInputElement
  checkbox.click()
  await ui.until(() => Boolean($('.delete-project__warn')), 'warning shown')
  const confirm = $('.delete-project .superego-button--danger') as HTMLButtonElement
  expect(confirm.textContent).toBe('Delete project and folder')

  // First attempt fails: dialog stays open with the error shown.
  confirm.click()
  await ui.until(() => Boolean($('.delete-project [role="alert"]')), 'error shown')
  expect($('.delete-project [role="alert"]')?.textContent).toContain("Can't delete /dev/acme")
  expect(calls).toEqual([{ id: 'acme', deleteFolders: true }])

  // Retry succeeds: dialog closes.
  fail = false
  confirm.click()
  await ui.until(() => !$('.delete-project'), 'dialog closed')
  expect(calls).toEqual([{ id: 'acme', deleteFolders: true }, { id: 'acme', deleteFolders: true }])
})

it('hides the folder-deletion option when the machine lacks project-delete-folders', async () => {
  const m = fakeMachine({
    threads: [testThread({ id: 'loose', title: 'Loose', cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null })],
    features: FEATURES.filter((f) => f !== 'project-delete-folders'),
    values: { projects: [project('acme', 'Acme')] as never },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'profile.ui': () => ({ hash: 'none', entries: [] }),
    },
  })
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'loose' } })
  await ui.until(() => Boolean(row('acme')), 'project row')

  rightClick(row('acme')!)
  await ui.until(() => Boolean(menuItem('Delete project…')), 'delete item')
  menuItem('Delete project…')!.click()
  await ui.until(() => Boolean($('.delete-project')), 'delete dialog')
  expect($('.delete-project input[type="checkbox"]')).toBeNull()
})
