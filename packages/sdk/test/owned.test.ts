// A machine an extension makes, as its author tests it: a test daemon stands in for the one at its ssh target (`owned`),
// linked to only while the extension says it runs, asleep and woken, and gone with what projects kept of its own.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { MachineEntry, ProjectRecord, ThreadInfo } from '@superegotools/protocol'
import { defineDaemonExtension, type DaemonApi } from '../src/index.ts'
import { say, testDaemon, type TestDaemon } from '../src/testing.ts'

const open: TestDaemon[] = []
afterEach(async () => { for (const daemon of open.splice(0).reverse()) await daemon.close(); vi.restoreAllMocks() })

it('links to a stand-in for the machine at its target, while the extension says it runs', async () => {
  const vm = await testDaemon({ model: [say('Counted.')] })
  open.push(vm)
  let stands: 'running' | 'stopped' | 'gone' = 'running'
  let api!: DaemonApi
  const linked: string[] = []
  const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
    api = superego
    superego.machines.own({
      look: async () => stands, start: async () => { if (stands !== 'gone') stands = 'running' }, stop: async () => { stands = 'stopped' },
      archive: async () => { throw new Error('not here') }, print: async () => '', delete: async () => { stands = 'gone' },
    })
  } })
  const mac = await testDaemon({ extensions: [vms], owned: (target) => target === 'me@vm-1' ? vm : undefined, linked: (target) => { expect(stands).toBe('running'); linked.push(target) } })
  open.push(mac)
  const { id } = await api.machines.add({ target: 'me@vm-1', label: 'Builds', kind: { icon: 'cloud', noun: 'VM' } })
  const entry = () => api.machines.list().find((m) => m.id === id) as MachineEntry | undefined
  await mac.until(() => entry()?.state === 'connected', 'the link')
  const there = <T>(method: string, params: object = {}) => mac.call<T>('relay.call', { machine: id, method, params })
  const thread = await there<ThreadInfo>('thread.start', { title: 'Seeds', prompt: 'Count' })
  await mac.until(async () => (await there<ThreadInfo[]>('thread.list'))[0]?.status.state === 'done', 'its answer')

  // A project with a setting of that machine's own.
  const farm = join(mac.dataDir, 'work', 'farm')
  mkdirSync(farm, { recursive: true })
  execFileSync('git', ['init', '-q', farm])
  const project = await mac.dispatch<{ id: string }>('project.create', { path: farm })
  const [record] = (await mac.dispatch<ProjectRecord[]>('project.records')).filter((r) => r.id === project.id)
  const daemon = entry()!.machine!.id
  await mac.dispatch('project.join', { project: { ...record, machineSettings: { [daemon]: { settings: { 'lead.concurrency': 2 }, updatedAt: Date.now() } } } })

  await api.machines.sleep(id)
  await mac.until(() => stands === 'stopped' && !entry()?.sleep?.pausing, 'it to stop')
  expect(await there('thread.lastAnswer', { thread: thread.id })).toEqual({ text: 'Counted.' })
  expect(linked).toEqual(['me@vm-1'])
  await mac.dispatch('machine.wake', { id })
  expect(entry()?.state).toBe('connected')
  expect(linked).toHaveLength(2)

  // Gone at its provider: off the list, its conversation here, and nothing of it left in the project.
  await api.machines.sleep(id)
  await mac.until(() => !entry()?.sleep?.pausing, 'it to stop')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  stands = 'gone'
  await expect(mac.dispatch('machine.wake', { id })).rejects.toMatchObject({ kind: 'gone' })
  expect(entry()).toBeUndefined()
  expect(await mac.call<ThreadInfo[]>('thread.list', { archived: true })).toMatchObject([{ title: 'Seeds', copy: { ended: { title: 'The VM is gone' } } }])
  await mac.until(async () => Object.keys((await mac.dispatch<ProjectRecord[]>('project.records')).find((r) => r.id === project.id)?.machineSettings?.[daemon]?.settings ?? {}).length === 0, 'its settings to leave the project')
})
