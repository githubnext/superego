// The Projects sidebar's daemon half on a real daemon: a project made starts its lead (a thread on the Lead profile,
// named after the project, remembered as its lead), unless the setting says not to; and the window's "no lead yet"
// starts one.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { testDaemon, type TestDaemon } from '@superego/sdk/testing'
import type { Project, ThreadInfo } from '@superego/protocol'
import sidebar from '../src/daemon.ts'
import { LEAD_THREAD, START_LEAD, START_ON_CREATE } from '../src/shared.ts'

let daemon: TestDaemon | undefined
const dirs: string[] = []
afterEach(async () => {
  await daemon?.close(); daemon = undefined
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const folder = () => { const dir = mkdtempSync(join(tmpdir(), 'projects-sidebar-')); dirs.push(dir); return dir }
const threadsIn = async (project: string) => (await daemon!.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.project.id === project)
/** A daemon with your `lead` profile and a `default` one, which new threads start with when they name none. */
async function withLead() {
  const dataDir = folder()
  mkdirSync(join(dataDir, 'profiles', 'default'), { recursive: true })
  writeFileSync(join(dataDir, 'profiles', 'default', 'profile.ts'), 'export default {}\n')
  return testDaemon({ extensions: [sidebar], dataDir, profile: { 'profile.ts': 'export default {}\n' }, profileName: 'lead' })
}
const named = async (project: string) => (await daemon!.call<Project>('project.get', { id: project })).settings[LEAD_THREAD]

it('starts a new project’s lead, on your Lead profile rather than its default, named after it, and remembers it', async () => {
  daemon = await withLead()
  expect((await daemon.call<ThreadInfo>('thread.start', {})).profile?.name).toBe('default')
  const project = await daemon.dispatch<Project>('project.create', { path: folder(), name: 'Site' })
  await daemon.until(async () => (await threadsIn(project.id)).length === 1, 'a thread started in it')
  const [lead] = await threadsIn(project.id)
  expect(lead!.profile).toMatchObject({ name: 'lead', scope: 'user' })
  expect(lead!.title).toBe('Site')
  await daemon.until(async () => (await named(project.id)) === lead!.id, 'remembered as its lead')
})

it('starts none when the setting is off, and one when the window asks', async () => {
  daemon = await withLead()
  await daemon.call('settings.set', { key: START_ON_CREATE, value: false })
  const project = await daemon.dispatch<Project>('project.create', { path: folder(), name: 'Quiet' })
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(await threadsIn(project.id)).toEqual([])
  const lead = await daemon.dispatch<ThreadInfo>(START_LEAD, { id: project.id })
  expect(lead).toMatchObject({ project: { id: project.id }, profile: { name: 'lead' }, title: 'Quiet' })
  expect(await named(project.id)).toBe(lead.id)
  await expect(daemon.dispatch(START_LEAD, { id: 'nope' })).rejects.toMatchObject({ kind: 'not_found' })
})

it('says so when there is no Lead profile to start one with', async () => {
  daemon = await testDaemon({ extensions: [sidebar] })
  await daemon.call('settings.set', { key: START_ON_CREATE, value: false })
  const project = await daemon.dispatch<Project>('project.create', { path: folder(), name: 'Bare' })
  await expect(daemon.dispatch(START_LEAD, { id: project.id })).rejects.toMatchObject({ kind: 'not_found' })
  expect(await threadsIn(project.id)).toEqual([])
})
