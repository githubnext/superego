// Each machine's lead of a project, in a real daemon (./harness.ts): remembered as it starts or is used, never another
// machine's, and what's kept of a shared lead from before leads were each machine's.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Project } from 'superego'
import { say, testDaemon, type TestDaemon } from 'superego/testing'
import { LEAD_THREAD } from '../shared.ts'
import { bundled, leadTest, profile } from './harness.ts'

const t = leadTest()
const { up } = t

/** This daemon's machine id, as projects name machines. */
const machineOf = () => readFileSync(join(t.daemon!.dataDir, 'machine-id'), 'utf8').trim()
const projectOf = (id: string) => t.daemon!.call<Project>('project.get', { id })


it("is remembered as its machine's lead of the project as it starts there, and as it's used where this machine names none", async () => {
  await up({ tickMs: 60_000 }, [say('Here.'), say('Also here.')])
  const dir = t.dir('lead-project-')
  const project = await t.daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  const me = machineOf()
  const named = async () => (await projectOf(project.id)).machineSettings?.[me]?.[LEAD_THREAD]
  const first = await t.daemon!.thread(undefined, { cwd: dir, title: 'First' })
  await t.daemon!.until(async () => (await named()) === first.id, 'the first lead remembered')
  // This machine's own: nothing shared.
  expect((await projectOf(project.id)).settings[LEAD_THREAD]).toBeUndefined()
  const second = await t.daemon!.thread(undefined, { cwd: dir, title: 'Second' })
  await t.daemon!.until(async () => (await named()) === second.id, 'a newer lead remembered as it starts')
  // A lane of it isn't the lead; nor is a thread outside any project.
  await t.daemon!.call('thread.start', { parent: second.id, title: 'Lane', noProfile: true })
  expect(await named()).toBe(second.id)
  // Each machine's own: not set as a shared setting.
  await expect(t.daemon!.dispatch('project.update', { id: project.id, settings: { [LEAD_THREAD]: first.id } })).rejects.toMatchObject({ kind: 'invalid' })
  // Forgotten, the first one used is it again; while one is named and there, using another doesn't take it.
  await t.daemon!.dispatch('project.update', { id: project.id, here: { [LEAD_THREAD]: null } })
  await t.daemon!.send(first, 'Still there?')
  await t.daemon!.until(async () => (await named()) === first.id, 'the one used remembered')
  await t.daemon!.send(second, 'And you?')
  expect(await named()).toBe(first.id)
}, 20_000)

it("never takes another machine's lead, and leaves what's there of a shared lead from before leads were each machine's", async () => {
  await up({ tickMs: 60_000 }, [say('Here.'), say('Also here.')])
  const dir = t.dir('lead-project-')
  const site = await t.daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  const other = t.dir('lead-project-')
  const elsewhere = await t.daemon!.dispatch<Project>('project.create', { path: other, name: 'Elsewhere' })
  const lead = await t.daemon!.thread(undefined, { cwd: dir, title: 'Lead' })
  const me = machineOf()
  await t.daemon!.until(async () => (await projectOf(site.id)).machineSettings?.[me]?.[LEAD_THREAD] === lead.id, 'remembered')
  // Workbox has its own lead of Site, and names it; Elsewhere's shared lead is workbox's too, and Site's another.
  await t.daemon!.restart({
    whileStopped: () => rewrite(t.daemon!, (p) => {
      if (p.id === site.id) { p.settings = { [LEAD_THREAD]: 'box-old' }; p.machineSettings = { box: { settings: { [LEAD_THREAD]: 'box-lead' }, updatedAt: 1 } } }
      if (p.id === elsewhere.id) { p.settings = { [LEAD_THREAD]: 'box-lead-2' }; p.machineSettings = { box: { settings: { [LEAD_THREAD]: 'box-lead-2' }, updatedAt: 1 } } }
    }),
  })
  // Site's shared lead named no machine's: gone; this machine's own kept. Elsewhere's is workbox's, for workbox to take.
  await t.daemon!.until(async () => (await projectOf(site.id)).settings[LEAD_THREAD] === undefined, 'the stray shared lead cleared')
  expect(await projectOf(site.id)).toMatchObject({ machineSettings: { [me]: { [LEAD_THREAD]: lead.id }, box: { [LEAD_THREAD]: 'box-lead' } } })
  expect((await projectOf(elsewhere.id)).settings[LEAD_THREAD]).toBe('box-lead-2')
  // A new lead here takes this machine's, and leaves workbox's.
  const next = await t.daemon!.thread(undefined, { cwd: dir, title: 'Next' })
  await t.daemon!.until(async () => (await projectOf(site.id)).machineSettings?.[me]?.[LEAD_THREAD] === next.id, 'the new one remembered')
  expect((await projectOf(site.id)).machineSettings?.box).toEqual({ [LEAD_THREAD]: 'box-lead' })
}, 30_000)

it("keeps each machine's last used lead from before leads were each machine's, not only the one the project's shared lead named", async () => {
  // Two machines with a folder of Site each, and Lead threads there; the project's shared lead named the Mac's.
  await up({ tickMs: 60_000 }, [say('Mac.'), say('Mac again.'), say('Mac later.')])
  const box = await testDaemon({ profileName: 'lead', profile: profile({ tickMs: 60_000 }), model: [say('Box.'), say('Box again.'), say('Box later.')], extensions: bundled })
  t.cleanups.push(() => box.close())
  const mac = t.daemon!
  const dirOf = () => t.dir('lead-project-')
  const [macDir, boxDir] = [dirOf(), dirOf()]
  const site = await mac.dispatch<Project>('project.create', { path: macDir, name: 'Site' })
  const boxSite = await box.dispatch<Project>('project.create', { path: boxDir, name: 'Site' })

  // The Mac: the lead the shared value names, and a Lead used since. Thread ids are each machine's: workbox has one of
  // the named one's id too.
  const named = await mac.thread('Hello', { cwd: macDir, title: 'Named' })
  const since = await mac.thread('Hello', { cwd: macDir, title: 'Used since' })
  // Workbox: an older lead used last, a newer one used before, an archived one newer still, and a lane.
  const old = await box.thread(undefined, { cwd: boxDir, title: 'Old' })
  const newer = await box.thread('Hello', { cwd: boxDir, title: 'Newer' })
  await box.send(old, 'Still there?')
  const archived = await box.thread('Hello', { cwd: boxDir, title: 'Archived' })
  await box.call('thread.archive', { thread: archived.id })
  await box.call('thread.start', { parent: newer.id, title: 'Lane', noProfile: true })

  // As before the upgrade: one id for Site on both, its lead shared (the Mac's), and no machine's own.
  const before = (p: Stored) => {
    if (p.id !== site.id && p.id !== boxSite.id) return
    p.id = site.id
    p.settings = { [LEAD_THREAD]: named.id }
    delete p.machineSettings
  }
  await mac.restart({ whileStopped: () => rewrite(mac, before) })
  await box.restart({ whileStopped: () => rewrite(box, before) })

  const macId = machineOf()
  const boxId = readFileSync(join(box.dataDir, 'machine-id'), 'utf8').trim()
  await mac.until(async () => (await projectOf(site.id)).machineSettings?.[macId]?.[LEAD_THREAD] === since.id, "the Mac's last used lead kept")
  await box.until(async () => (await box.call<Project>('project.get', { id: site.id })).machineSettings?.[boxId]?.[LEAD_THREAD] === old.id, "workbox's last used lead kept")
  // The shared one gone on both: each machine has its own.
  await mac.until(async () => (await projectOf(site.id)).settings[LEAD_THREAD] === undefined, 'the shared lead gone here')
  await box.until(async () => (await box.call<Project>('project.get', { id: site.id })).settings[LEAD_THREAD] === undefined, 'the shared lead gone there')
}, 40_000)

type Stored = { id: string; settings: Record<string, unknown>; machineSettings?: unknown }
/** Change a stopped daemon's stored projects. */
function rewrite(on: TestDaemon, change: (p: Stored) => void) {
  const file = join(on.dataDir, 'projects.json')
  const stored = JSON.parse(readFileSync(file, 'utf8')) as { projects: Stored[] }
  for (const p of stored.projects) change(p)
  writeFileSync(file, JSON.stringify(stored))
}
