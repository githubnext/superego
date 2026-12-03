// A project's empty lead conversation, as the sidebar and New project open it: in its folder on the machine, on Lead,
// named after it, headed "Lead <project>", with a line naming its leads on other machines.
import { expect, it } from 'vitest'
import { testThread } from '@superego/sdk/testing'
import type { Project } from '@superego/protocol'
import { leadDraft, machineName, otherLeads } from '../src/draft.ts'

const project: Pick<Project, 'name' | 'paths' | 'machineSettings'> = {
  name: 'Tuna', paths: ['/dev/tuna'],
  machineSettings: { 'local-daemon': { leadThread: 'mac-lead' }, 'box-daemon': { leadThread: 'box-lead' }, 'old-daemon': { leadThread: 'gone' } },
}
const machines = [
  { id: 'local', label: 'This computer', machine: { id: 'local-daemon', hostname: 'Mac.local' } },
  { id: 'box', label: 'workbox', machine: { id: 'box-daemon' } },
  { id: 'old', label: 'old', machine: { id: 'old-daemon' } },
]
const threads = {
  local: [testThread({ id: 'mac-lead', title: 'Combo mode polish' })],
  box: [testThread({ id: 'box-lead', title: 'Load tests' })],
  old: [],
}

it('names the leads on the other machines, as the project records them, and heads it after the project', () => {
  expect(otherLeads(project, 'local', machines, threads)).toEqual([{ label: 'workbox', title: 'Load tests' }])
  expect(leadDraft('local', project, otherLeads(project, 'local', machines, threads))).toEqual({
    machine: 'local', cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', heading: 'Lead Tuna', note: 'workbox\'s lead: “Load tests”',
  })
  // From workbox's side, this computer's lead, by its name ("This computer" there would read as workbox).
  expect(leadDraft('box', { ...project, paths: ['/home/me/tuna'] }, otherLeads(project, 'box', machines, threads))?.note).toBe('Mac\'s lead: “Combo mode polish”')
  expect(machineName({ id: 'local', label: 'This computer' })).toBe('This computer')
  // No lead elsewhere: no line; no folder: no draft.
  expect(leadDraft('local', project)).toEqual({ machine: 'local', cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', heading: 'Lead Tuna' })
  expect(leadDraft('local', { name: 'Tuna', paths: [] })).toBeUndefined()
})
