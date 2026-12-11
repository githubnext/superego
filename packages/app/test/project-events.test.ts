// A project new to the window (project-events.ts): one that appears on a machine after the window first heard its
// projects, not one kept in step from another of its machines; `first` once, as every window remembers it.
import { expect, it } from 'vitest'
import type { Project } from '@superegotools/protocol'
import { heardProjects, projectsCreated } from '../src/renderer/project-events.ts'
import { iconProblem } from '../src/renderer/project-fields.tsx'

const project = (id: string): Project => ({ id, name: id, settings: {}, paths: [`/work/${id}`], createdAt: 1, updatedAt: 1 })

it("hears what's new after each machine's first list, and the first project once", () => {
  const heard = heardProjects()
  let had = false
  const record = () => { had = true }
  // The first lists aren't news, however many they hold; the laptop has none yet.
  expect(projectsCreated(heard, { local: [], box: undefined }, had, record)).toEqual([])
  expect(had).toBe(false)
  // Made here: the first.
  expect(projectsCreated(heard, { local: [project('a')], box: undefined }, had, record)).toEqual([{ machine: 'local', project: project('a'), first: true }])
  expect(had).toBe(true)
  // The box heard at last, with the same project kept in step, and one of its own from before: neither is new.
  expect(projectsCreated(heard, { local: [project('a')], box: [project('a'), project('b')] }, had, record)).toEqual([])
  // One the box makes, then the same one joined here: new once.
  expect(projectsCreated(heard, { local: [project('a')], box: [project('a'), project('b'), project('c')] }, had, record)).toEqual([{ machine: 'box', project: project('c'), first: false }])
  expect(projectsCreated(heard, { local: [project('a'), project('c')], box: [project('a'), project('b'), project('c')] }, had, record)).toEqual([])
})

it("knows a window's machines had projects from what it first hears", () => {
  let had = false
  expect(projectsCreated(heardProjects(), { local: [project('a')] }, had, () => { had = true })).toEqual([])
  expect(had).toBe(true)
})

it('takes an emoji, a name Phosphor has, or a full path for an icon', () => {
  expect(iconProblem('')).toBeUndefined()
  expect(iconProblem('🦊')).toBeUndefined()
  expect(iconProblem('rocket-launch')).toBeUndefined()
  expect(iconProblem('/Users/me/logo.png')).toBeUndefined()
  expect(iconProblem('rocketship')).toBe('No icon named rocketship')
  expect(iconProblem('logo.png')).toBe('An image by its full path, or Image…')
  expect(iconProblem('🦊 🚀')).toBe('One emoji or one icon name')
})
