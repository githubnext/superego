// A project's conversation on Lead, in a real daemon (./harness.ts): a Lead thread at a project's top level becomes its
// machine's conversation (`Project.conversations`, the core's) as it starts as the window's empty conversation, or runs
// while none live is named, never
// another machine's; the lead threads an older daemon named (`leadThread`) are each machine's conversation after; the
// thread is titled after its plan; and what waits on the user in it is its `facts.waiting`.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Project, ThreadInfo } from 'superego'
import { callTool, say, type TestDaemon } from 'superego/testing'
import { BOARD, type Board } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()
const { up } = t

/** This daemon's machine id, as projects name machines. */
const machineOf = () => readFileSync(join(t.daemon!.dataDir, 'machine-id'), 'utf8').trim()
const projectOf = (id: string) => t.daemon!.call<Project>('project.get', { id })
/** A Lead thread started as the window's empty conversation of the project in `cwd` starts one (`conversation`). */
const conversation = (cwd: string, title: string) => t.daemon!.call<ThreadInfo>('thread.start', { cwd, title, profile: 'lead', conversation: true })

it("becomes its machine's conversation of the project as it starts there as one, or runs while none live is named", async () => {
  await up({ tickMs: 60_000 }, [say('Here.'), say('Also here.')])
  const dir = t.dir('lead-project-')
  const project = await t.daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  const me = machineOf()
  // Lead's is the project's conversation profile: it's there.
  expect((await projectOf(project.id)).conversationProfile).toBe('lead')
  const named = async () => (await projectOf(project.id)).conversations?.[me]
  // Started as any thread is (⌘N), not as it starts.
  const plain = await t.daemon!.thread(undefined, { cwd: dir, title: 'Plain' })
  expect(plain.profile?.name).toBe('lead')
  expect(await named()).toBeUndefined()
  const first = await conversation(dir, 'First')
  expect(await named()).toBe(first.id)
  // Bookkeeping, not a setting: nothing in the machine's settings.
  expect((await projectOf(project.id)).machineSettings?.[me]).toEqual({})
  // Another started while the first is there doesn't take it; nor does a lane of it.
  const second = await t.daemon!.thread(undefined, { cwd: dir, title: 'Second' })
  await t.daemon!.call('thread.start', { parent: second.id, title: 'Lane', noProfile: true })
  expect(await named()).toBe(first.id)
  // Archived, the next one used is it.
  await t.daemon!.call('thread.archive', { thread: first.id })
  await t.daemon!.send(second, 'Still there?')
  await t.daemon!.until(async () => (await named()) === second.id, 'the one used named')
  // Forgotten (null), the next one used is it again; named, it's that one.
  await t.daemon!.dispatch('project.update', { id: project.id, conversation: null })
  expect((await projectOf(project.id)).conversations).toBeUndefined()
  await t.daemon!.call('thread.unarchive', { thread: first.id })
  await t.daemon!.send(first, 'And you?')
  await t.daemon!.until(async () => (await named()) === first.id, 'the first one again')
  await t.daemon!.dispatch('project.update', { id: project.id, conversation: second.id })
  expect(await named()).toBe(second.id)
}, 20_000)

it('takes the profile the project names for its conversation instead', async () => {
  await up({ tickMs: 60_000 }, [say('Here.')])
  const dir = t.dir('lead-project-')
  const project = await t.daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  await t.daemon!.dispatch('project.update', { id: project.id, settings: { conversationProfile: 'other' } })
  expect((await projectOf(project.id)).conversationProfile).toBe('other')
  // A Lead thread isn't the conversation of a project whose conversation runs on another profile.
  await conversation(dir, 'Lead')
  expect((await projectOf(project.id)).conversations).toBeUndefined()
  await expect(t.daemon!.dispatch('project.update', { id: project.id, settings: { conversationProfile: '' } })).rejects.toMatchObject({ kind: 'invalid_params' })
})

it("keeps each machine's lead thread an older daemon named as its conversation, and never takes another machine's", async () => {
  await up({ tickMs: 60_000 }, [say('Here.')])
  const dir = t.dir('lead-project-')
  const site = await t.daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  const other = t.dir('lead-project-')
  const elsewhere = await t.daemon!.dispatch<Project>('project.create', { path: other, name: 'Elsewhere' })
  const lead = await t.daemon!.thread(undefined, { cwd: dir, title: 'Lead' })
  const me = machineOf()
  // As an older daemon left them: each machine's lead in its own settings, beside another of its own; a shared one
  // from before that; a machine naming none.
  await t.daemon!.restart({
    whileStopped: () => rewrite(t.daemon!, (p) => {
      if (p.id === site.id) {
        p.settings = { leadThread: 'old-shared' }
        p.machineSettings = { [me]: { settings: { leadThread: lead.id, leadLanesMachine: 'box' }, updatedAt: 5 }, box: { settings: { leadThread: 'box-lead' }, updatedAt: 1 } }
      }
      if (p.id === elsewhere.id) p.machineSettings = { box: { settings: { leadThread: 'box-lead-2' }, updatedAt: 1 }, gone: { settings: {}, updatedAt: 1 } }
    }),
  })
  expect(await projectOf(site.id)).toMatchObject({
    settings: {}, conversations: { [me]: lead.id, box: 'box-lead' },
    machineSettings: { [me]: { leadLanesMachine: 'box' }, box: {} },
  })
  expect(await projectOf(elsewhere.id)).toMatchObject({ conversations: { box: 'box-lead-2' }, machineSettings: { box: {}, gone: {} } })
  // Moved for good, when they last changed left as they were (another machine's newer word wins still).
  const stored = JSON.parse(readFileSync(join(t.daemon!.dataDir, 'projects.json'), 'utf8')) as { projects: Stored[] }
  expect(stored.projects.find((p) => p.id === site.id)!.machineSettings).toEqual({
    [me]: { settings: { leadLanesMachine: 'box' }, conversation: lead.id, updatedAt: 5 }, box: { settings: {}, conversation: 'box-lead', updatedAt: 1 },
  })
  // A new Lead thread here in Elsewhere is this machine's, and leaves workbox's.
  const next = await conversation(other, 'Next')
  expect((await projectOf(elsewhere.id)).conversations).toEqual({ box: 'box-lead-2', [me]: next.id })
}, 30_000)

it('titles its thread after its plan (not once the user titled it), and counts what waits on the user in it as its facts.waiting', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { title: 'Public site', waves: [{ lanes: ['Hero', 'Docs'] }] }),
    callTool('board_ask', { question: 'Which domain?', options: ['.com', '.dev'] }),
    callTool('board_ask', { question: 'Ship it?', options: ['Yes', 'No'] }),
    say('Planned, two questions on the board.'),
    callTool('board_plan', { title: 'Public site, again', waves: [{ lanes: ['Hero', 'Docs'] }] }),
    say('Planned again.'),
  ])
  const dir = t.dir('lead-project-')
  await t.daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  const lead = await t.daemon!.thread('Plan the site', { cwd: dir, title: 'Lead' })
  const read = async () => (await t.daemon!.call<ThreadInfo[]>('thread.list', {})).find((x) => x.id === lead.id)!
  await t.daemon!.until(async () => (await read()).title === 'Public site', 'titled after its plan')
  await t.daemon!.until(async () => (await read()).facts?.waiting === 2, 'two open decisions waiting')
  // The user titles it: planned again, it keeps theirs.
  await t.daemon!.dispatch('thread.rename', { thread: lead.id, title: 'My site' })
  await t.daemon!.send(lead.id, 'Plan it again')
  await t.daemon!.idle(lead.id)
  expect((await t.daemon!.toolCalls(lead.id)).at(-1)).toMatchObject({ name: 'board_plan' })
  expect((await read()).title).toBe('My site')
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const [domain, ship] = watched.value.decisions
  await t.daemon!.dispatch('lead.decide', { id: lead.id, decision: domain!.id, text: '.dev' })
  await t.daemon!.until(async () => (await read()).facts?.waiting === 1, 'one answered')
  await t.daemon!.dispatch('lead.decide', { id: lead.id, decision: ship!.id, text: 'Yes' })
  await t.daemon!.until(async () => (await read()).facts?.waiting === undefined, 'nothing waiting')
  // A thread that isn't a lead's has nothing waiting.
  expect((await t.daemon!.call<ThreadInfo[]>('thread.list', {})).filter((x) => x.facts?.waiting)).toEqual([])
}, 20_000)

type Stored = { id: string; settings: Record<string, unknown>; machineSettings?: unknown }
/** Change a stopped daemon's stored projects. */
function rewrite(on: TestDaemon, change: (p: Stored) => void) {
  const file = join(on.dataDir, 'projects.json')
  const stored = JSON.parse(readFileSync(file, 'utf8')) as { projects: Stored[] }
  for (const p of stored.projects) change(p)
  writeFileSync(file, JSON.stringify(stored))
}
