// @vitest-environment happy-dom
// New project on a folder whose repository is several projects already, over a real daemon: each is offered by name
// (Add to the one picked), and a separate project is made apart from every one of them, never joined to one by sync.
// A folder that isn't there yet is made first (Create it), where the machine can.
import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Project } from '@superegotools/protocol'
import { daemonMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)

let dir: string
let daemon: TestDaemon
let ui: TestWindow | undefined
// The user's home folder on the machine (the test daemon's, in this process): where `~` is, and missing folders are made.
let home: string
const was = process.env.HOME
beforeEach(async () => {
  localStorage.clear()
  dir = await realpath(await mkdtemp(join(tmpdir(), 'superego-new-project-')))
  home = join(dir, 'home')
  await mkdir(home)
  process.env.HOME = home
  daemon = await testDaemon({ model: 'echo' })
})
afterEach(async () => {
  await ui?.unmount(); ui = undefined; await daemon.close()
  process.env.HOME = was
  await rm(dir, { recursive: true, force: true })
})

const checkout = async (name: string) => {
  const path = join(dir, name)
  await mkdir(path)
  execFileSync('git', ['init', '-q', path])
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', 'git@github.com:acme/acme.git'])
  return path
}
const create = (params: Record<string, unknown>) => daemon.call<Project>('action.run', { id: 'project.create', params })

it('offers each project of the repository by name, and makes a separate one apart from all of them', async () => {
  const acme = await create({ path: await checkout('acme'), name: 'Acme' })
  const labs = await create({ path: await checkout('labs'), name: 'Acme labs', apart: [acme.id] })
  ui = await mountUi({ window: true, machines: [daemon] })

  // Both offered, the oldest first; Labs picked, the folder is added to it.
  const third = await checkout('third')
  await ui.registry.router.dispatch('project.new', { machine: 'local', path: third })
  await ui.until(() => Boolean($('.new-project__known-pick')), 'the offer of both')
  const pick = $<HTMLSelectElement>('.new-project__known-pick')!
  expect([...pick.options].map((o) => o.textContent?.replace(/ \(.*\)$/, ''))).toEqual(['Acme', 'Acme labs'])
  expect(pick.value).toBe(acme.id)
  pick.value = labs.id
  pick.dispatchEvent(new Event('change', { bubbles: true }))
  await ui.until(() => Boolean([...document.querySelectorAll('button')].find((b) => b.textContent === 'Add to Acme labs')), 'Add to Acme labs')
  await ui.window!.click('Add to Acme labs')
  await ui.until(() => !$('.new-project'), 'closed')
  const listed = await daemon.call<Project[]>('action.run', { id: 'project.list', params: {} })
  expect(listed.find((p) => p.id === labs.id)?.paths).toContain(await realpath(third))

  // Another checkout made a project of its own: apart from both.
  const fourth = await checkout('fourth')
  await ui.registry.router.dispatch('project.new', { machine: 'local', path: fourth })
  await ui.until(() => Boolean($('.new-project__known')), 'the offer again')
  await ui.type('.new-project__identity input', 'Experiments')
  await ui.window!.click('Make a separate project')
  await ui.until(() => !$('.new-project'), 'closed again')
  const records = await daemon.call<{ id: string; name?: string; apart?: string[] }[]>('action.run', { id: 'project.records', params: {} })
  expect(records.find((r) => r.name === 'Experiments')?.apart?.toSorted()).toEqual([acme.id, labs.id].toSorted())
})

const problem = () => $('.new-project__problem')?.textContent ?? ''
const listed = () => daemon.call<Project[]>('action.run', { id: 'project.list', params: {} })
/** New project on `path`, a moment past when the dialog asks the machine about it. */
const newProject = async (path: string) => {
  await ui!.registry.router.dispatch('project.new', { machine: 'local', path })
  await ui!.until(() => Boolean($('.new-project')), 'the dialog')
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 600))

it('offers to make a folder that isn\'t there, on by default, and makes it before the project', async () => {
  ui = await mountUi({ window: true, machines: [daemon] })
  await newProject('~/dev/skippy')
  await ui.until(() => Boolean($('.new-project__missing')), 'No folder there yet')
  expect($('.new-project__missing')!.textContent).toContain('No folder there yet')
  expect($<HTMLInputElement>('.new-project__make input')!.checked).toBe(true)
  await ui.window!.click('Create')
  await ui.until(() => !$('.new-project'), 'closed')
  const skippy = join(home, 'dev', 'skippy')
  expect(statSync(skippy).isDirectory()).toBe(true)
  expect(existsSync(join(skippy, '.git'))).toBe(false)
  expect((await listed()).find((p) => p.name === 'skippy')?.paths).toEqual([skippy])

  // A folder that's there: nothing offered.
  await mkdir(join(home, 'here'))
  await newProject('~/here')
  await settle()
  expect($('.new-project__missing')).toBeNull()
  expect(problem()).toBe('')
})

it('says why it can\'t make a folder outside the home folder, and why making one failed', async () => {
  ui = await mountUi({ window: true, machines: [daemon] })
  await newProject(join(dir, 'elsewhere', 'deep', 'skippy'))
  await ui.until(() => /home folder/.test(problem()), 'why not')
  expect($('.new-project__missing')).toBeNull()
  await ui.window!.click('Cancel')
  await ui.until(() => !$('.new-project'), 'closed')

  await mkdir(join(home, 'locked'))
  await chmod(join(home, 'locked'), 0o500)
  try {
    await newProject('~/locked/skippy')
    await ui.until(() => Boolean($('.new-project__missing')), 'offered')
    await ui.window!.click('Create')
    await ui.until(() => problem().includes("Couldn't make ~/locked/skippy: no permission"), 'the failure')
    expect($('.new-project')).not.toBeNull()
  } finally {
    await chmod(join(home, 'locked'), 0o700)
  }
})

it('offers nothing on a machine that can\'t make a folder, as before', async () => {
  const old = daemonMachine(daemon)
  old.entry.features = (old.entry.features ?? []).filter((f) => f !== 'project-folder-create')
  ui = await mountUi({ window: true, machines: [old] })
  await newProject('~/dev/skippy')
  await settle()
  expect($('.new-project__missing')).toBeNull()
  await ui.window!.click('Create')
  await ui.until(() => /No folder/.test(problem()), 'Create says what\'s wrong')
  expect(existsSync(join(home, 'dev'))).toBe(false)
})
