// @vitest-environment happy-dom
// New project on a folder whose repository is several projects already, over a real daemon: each is offered by name
// (Add to the one picked), and a separate project is made apart from every one of them, never joined to one by sync.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Project } from '@superego/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)

let dir: string
let daemon: TestDaemon
let ui: TestWindow | undefined
beforeEach(async () => {
  localStorage.clear()
  dir = await mkdtemp(join(tmpdir(), 'superego-new-project-'))
  daemon = await testDaemon({ model: 'echo' })
})
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close(); await rm(dir, { recursive: true, force: true }) })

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
