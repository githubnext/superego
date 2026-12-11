// A project's empty conversation, as the sidebar and New project open it: in its folder on the machine, on its
// conversation profile, named and headed after it, with a line naming its conversations on other machines
// (`Project.conversations`).
import { expect, it } from 'vitest'
import { testThread } from '../../sdk/src/testing.ts'
import type { Project } from '@superegotools/protocol'
import { leadDraft, machineName, otherLeads } from '../src/renderer/sidebar/draft.ts'

const project: Pick<Project, 'name' | 'paths' | 'conversations' | 'conversationProfile'> = {
  name: 'Tuna', paths: ['/dev/tuna'], conversationProfile: 'lead',
  conversations: { 'local-daemon': 'mac-lead', 'box-daemon': 'box-lead', 'old-daemon': 'gone' },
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

it('names the conversations on the other machines, as the project records them, and heads it after the project', () => {
  expect(otherLeads(project, 'local', machines, threads)).toEqual([{ label: 'workbox', title: 'Load tests' }])
  expect(leadDraft('local', project, otherLeads(project, 'local', machines, threads))).toEqual({
    machine: 'local', cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', heading: 'Tuna', note: 'On workbox: “Load tests”', conversation: true,
  })
  // From workbox's side, this computer's lead, by its name ("This computer" there would read as workbox).
  expect(leadDraft('box', { ...project, paths: ['/home/me/tuna'] }, otherLeads(project, 'box', machines, threads))?.note).toBe('On Mac: “Combo mode polish”')
  expect(machineName({ id: 'local', label: 'This computer' })).toBe('This computer')
  // No lead elsewhere: no line; no folder: no draft.
  expect(leadDraft('local', project)).toEqual({ machine: 'local', cwd: '/dev/tuna', profile: 'lead', title: 'Tuna', heading: 'Tuna', conversation: true })
  expect(leadDraft('local', { name: 'Tuna', paths: [] })).toBeUndefined()
  // No conversation profile (plain Superego): the project's default.
  expect(leadDraft('local', { name: 'Tuna', paths: ['/dev/tuna'] })).toEqual({ machine: 'local', cwd: '/dev/tuna', title: 'Tuna', heading: 'Tuna', conversation: true })
})
