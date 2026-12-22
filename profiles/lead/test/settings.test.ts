// Lead's settings, in a real daemon (./harness.ts): "Lanes at once" and "Lanes may run on" are the machine's (Settings →
// Agents & Profiles → Lanes); "Lanes run as" (a profile, each machine's own), "Stalled after" and "Review branches push
// to" each project's (Project settings). The two that were the machine's are carried over once into each project, then
// gone from its settings.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Project, ProjectSettingInfo } from 'superego'
import { say, testDaemon } from 'superego/testing'
import { LANES_PROFILE, PUSH_REMOTE, RETIRED, SETTINGS, STALLED_AFTER } from '../shared.ts'
import { bundled, leadTest, profile } from './harness.ts'

const t = leadTest()
const machineOf = () => readFileSync(join(t.daemon!.dataDir, 'machine-id'), 'utf8').trim()

it('has the machine\'s settings in a section "Lanes", and offers "Lanes run as", "Stalled after" and "Review branches push to" as project settings', async () => {
  await t.up({ tickMs: 60_000 }, [say('Here.')])
  type Sections = { sections: { id: string; title: string; settings: { key: string; title: string }[] }[] }
  const { value: { sections } } = await t.daemon!.call<{ value: Sections }>('settings.watch', {})
  const lanes = sections.find((s) => s.id === 'lead')!
  expect(lanes.title).toBe('Lanes')
  expect(lanes.settings.map((s) => s.title)).toEqual(['Lanes at once', 'Lanes may run on'])
  expect(lanes.settings.map((s) => s.key)).toEqual([SETTINGS.cap, SETTINGS.machines])

  // Lead's daemon half set up.
  await t.daemon!.thread('Hi', { title: 'Lead' })
  const declared = await t.daemon!.watch<ProjectSettingInfo[]>('project.settings')
  const offered = await declared.until((all) => all.some((s) => s.key === LANES_PROFILE), 'offered')
  expect(offered.find((s) => s.key === LANES_PROFILE)).toMatchObject({
    title: 'Lanes run as', machine: true, profile: { nullLabel: "The folder's default" }, schema: { type: 'string', minLength: 1 },
  })
  expect(offered.find((s) => s.key === STALLED_AFTER)).toMatchObject({ title: 'Stalled after', schema: { type: 'integer', minimum: 1, maximum: 240 } })
  expect(offered.find((s) => s.key === STALLED_AFTER)!.machine).toBeUndefined()
  // Review branches push to: the project's, on every machine; unset, Lead asks before every push.
  expect(offered.find((s) => s.key === PUSH_REMOTE)).toMatchObject({ title: 'Review branches push to', schema: { type: 'string' } })
  expect(offered.find((s) => s.key === PUSH_REMOTE)!.machine).toBeUndefined()
  await declared.stop()
}, 20_000)

it("carries the machine's old Lanes run as and Stalled after over into each project once, one set already kept, and retires them", async () => {
  const dataDir = t.dir('lead-data-')
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ [RETIRED.profile]: 'plain', [RETIRED.stalled]: 30, [SETTINGS.cap]: 2 }))
  t.daemon = await testDaemon({ dataDir, profileName: 'lead', profile: profile({ tickMs: 60_000 }), model: [say('Here.'), say('Again.')], extensions: bundled })
  const me = machineOf()
  const site = await t.daemon.dispatch<Project>('project.create', { path: t.dir('lead-site-'), name: 'Site' })
  // Shop's project file says its own Stalled after already: kept.
  const repo = t.repo()
  mkdirSync(join(repo, '.superego'))
  writeFileSync(join(repo, '.superego', 'project.json'), JSON.stringify({ id: 'shop', name: 'Shop', settings: { [STALLED_AFTER]: 5 } }))
  const shop = await t.daemon.dispatch<Project>('project.create', { path: repo })
  expect(shop.settings[STALLED_AFTER]).toBe(5)

  // Lead set up.
  await t.daemon.thread('Hi', { cwd: repo, title: 'Lead' })
  const get = (id: string) => t.daemon!.call<Project>('project.get', { id })
  await t.daemon.until(async () => (await get(site.id)).settings[STALLED_AFTER] === 30, 'carried over into Site')
  expect((await get(site.id)).machineSettings?.[me]).toEqual({ [LANES_PROFILE]: 'plain' })
  expect((await get(shop.id)).settings[STALLED_AFTER]).toBe(5)
  expect((await get(shop.id)).machineSettings?.[me]).toEqual({ [LANES_PROFILE]: 'plain' })
  await t.daemon.until(async () => !(RETIRED.profile in JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8'))), 'retired')
  const kept = JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8')) as Record<string, unknown>
  expect(kept).toEqual({ [SETTINGS.cap]: 2 })

  // Once: a project's changed since keeps its own as the daemon starts again.
  await t.daemon.dispatch('project.update', { id: site.id, settings: { [STALLED_AFTER]: null } })
  await t.daemon.restart()
  await t.daemon.thread('Hi', { cwd: repo, title: 'Lead again' })
  expect((await get(site.id)).settings[STALLED_AFTER]).toBeUndefined()
}, 30_000)
