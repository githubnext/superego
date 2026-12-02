// The sidebar's rows from what machines say: one row a project across machines, its lead (named, else the newest
// top-level Lead), lanes and other threads, a stable order; the foot's count and the empty state's folders; a lead's
// word, and what stays said until the project is opened.
import { expect, it } from 'vitest'
import { testThread } from '@superego/sdk/testing'
import type { Project, Status, ThreadInfo } from '@superego/protocol'
import { keep, projectRows, shown, shownOthers, sidebarSteps, toneOf, usedFolders, type Source } from '../src/model.ts'

const project = (id: string, name: string, createdAt: number, settings: Project['settings'] = {}, path = `/dev/${id}`): Project =>
  ({ id, name, settings, createdAt, updatedAt: createdAt, paths: [path] })
const lead = { name: 'lead', scope: 'app' as const, dir: '/app/lead' }
const t = (id: string, rest: Partial<ThreadInfo> & { in?: string } = {}): ThreadInfo => {
  const { in: where, ...info } = rest
  return testThread({
    id, title: id, createdAt: 1, activeAt: 1,
    ...(where ? { cwd: `/dev/${where}`, project: { root: `/dev/${where}`, name: where, id: where } } : { cwd: '/tmp', project: { root: '/tmp', name: 'tmp' } }),
    ...info,
  })
}
const status = (state: Status['state']): Status => ({ state })
const local = { id: 'local', label: 'Mac' }
const box = { id: 'box', label: 'workbox' }

it('makes a row a project, across machines, with its lead, lanes and other threads', () => {
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, { leadThread: 'named' }), project('app', 'App', 1)], threads: [
      t('named', { in: 'site', title: 'The lead' }),
      t('newer-lead', { in: 'site', profile: lead, createdAt: 5 }),
      t('lane', { in: 'site', parent: 'named', status: status('working') }),
      t('sub', { in: 'site', parent: 'lane' }),
      t('other', { in: 'site', activeAt: 9 }),
      t('loose'), t('loose2'),
      t('old-lead', { in: 'app', profile: lead, createdAt: 1 }),
      t('new-lead', { in: 'app', profile: lead, createdAt: 3 }),
      t('lane-lead', { in: 'app', profile: lead, createdAt: 4, parent: 'old-lead' }),
    ] },
    { machine: box, projects: [project('app', 'App', 1, {}, '/home/me/app')], threads: [] },
  ]
  const { rows, outside } = projectRows(sources, { machine: 'local', thread: 'other' }, 'created')
  expect(rows.map((r) => r.name)).toEqual(['Site', 'App'])
  const [site, app] = rows
  expect(site!.lead?.thread.id).toBe('named')
  expect(site!.lanes.map((l) => l.id)).toEqual(['lane'])
  expect(site!.others.map((o) => o.thread.id)).toEqual(['other', 'newer-lead'])
  expect(site!.open).toBe(true)
  // No lead named: the newest top-level Lead.
  expect(app!.lead?.thread.id).toBe('new-lead')
  expect(app!.machines.map((m) => m.label)).toEqual(['Mac', 'workbox'])
  expect(app!.open).toBe(false)
  expect(outside).toBe(2)
  expect(projectRows(sources, undefined, 'name').rows.map((r) => r.name)).toEqual(['App', 'Site'])
})

it('falls back from a named lead that is gone', () => {
  const sources: Source[] = [{ machine: local, projects: [project('site', 'Site', 1, { leadThread: 'gone' })], threads: [t('l', { in: 'site', profile: lead })] }]
  expect(projectRows(sources, undefined, 'created').rows[0]!.lead?.thread.id).toBe('l')
  const none: Source[] = [{ machine: local, projects: [project('site', 'Site', 1)], threads: [t('plain', { in: 'site' })] }]
  expect(projectRows(none, undefined, 'created').rows[0]!.lead).toBeUndefined()
})

it('steps through the leads and the open project\'s threads as shown; a lane stands under its lead', () => {
  const sources: Source[] = [{ machine: local, projects: [project('site', 'Site', 2, { leadThread: 'site-lead' }), project('app', 'App', 1), project('tuna', 'Tuna', 0, { leadThread: 'tuna-lead' })], threads: [
    t('site-lead', { in: 'site' }), t('lane', { in: 'site', parent: 'site-lead' }),
    ...[1, 2, 3, 4, 5].map((n) => t(`other${n}`, { in: 'site', activeAt: 10 - n })),
    t('app-plain', { in: 'app' }),
    t('tuna-lead', { in: 'tuna' }),
  ] }]
  const ids = (steps: { threads: { thread: string }[]; at?: number }) => [steps.threads.map((s) => s.thread), steps.at]
  const on = (thread: string) => ({ machine: 'local', thread })
  const rows = (selection?: { machine: string; thread: string }) => projectRows(sources, selection, 'created').rows
  // Nothing open: the leads (App has none: its row starts one, not a step); its plain thread isn't shown.
  expect(ids(sidebarSteps(rows(), undefined, undefined))).toEqual([['site-lead', 'tuna-lead'], undefined])
  // Site open: its first three others under its lead, or all of them shown.
  expect(ids(sidebarSteps(rows(on('site-lead')), undefined, on('site-lead')))).toEqual([['site-lead', 'other1', 'other2', 'other3', 'tuna-lead'], undefined])
  expect(sidebarSteps(rows(on('site-lead')), 'site', on('site-lead')).threads).toHaveLength(7)
  // One past the first three, selected, shows (and is stepped from) where it is.
  const fifth = rows(on('other5'))[0]!
  expect(shownOthers(fifth, false, on('other5')).map((o) => o.thread.id)).toEqual(['other1', 'other2', 'other3', 'other5'])
  expect(ids(sidebarSteps(rows(on('other5')), undefined, on('other5')))).toEqual([['site-lead', 'other1', 'other2', 'other3', 'other5', 'tuna-lead'], undefined])
  // A lane: under its lead.
  expect(ids(sidebarSteps(rows(on('lane')), undefined, on('lane')))).toEqual([['site-lead', 'other1', 'other2', 'other3', 'tuna-lead'], 0])
  // An open project without a lead: its threads, nothing to stand under.
  expect(ids(sidebarSteps(rows(on('app-plain')), undefined, on('app-plain')))).toEqual([['site-lead', 'app-plain', 'tuna-lead'], undefined])
})

it('offers the folders threads outside any project ran in, newest first, once each', () => {
  const sources: Source[] = [{ machine: local, projects: [], threads: [
    t('a', { cwd: '/x', project: { root: '/x', name: 'x' }, activeAt: 1 }),
    t('b', { cwd: '/y', project: { root: '/y', name: 'y' }, activeAt: 5 }),
    t('c', { cwd: '/x', project: { root: '/x', name: 'x' }, activeAt: 3 }),
    t('d', { in: 'site' }),
  ] }]
  expect(usedFolders(sources)).toEqual([{ machine: 'local', path: '/y' }, { machine: 'local', path: '/x' }])
})

it("says what a lead is doing: it needs you, its lanes work, it has news, it's quiet", () => {
  const l = (state: Status['state']) => t('l', { status: status(state) })
  expect(toneOf(undefined, [], 0, null)).toEqual({ tone: 'none', text: 'no lead yet' })
  expect(toneOf(l('blocked'), [], 0, null).text).toBe('needs you')
  expect(toneOf(l('idle'), [], 1, null).text).toBe('needs you')
  expect(toneOf(l('idle'), [t('x', { status: status('error') })], 0, null).text).toBe('needs you')
  expect(toneOf(l('idle'), [], 0, { decisions: [{ answer: 'yes' }, {}] }).text).toBe('needs you')
  expect(toneOf(l('idle'), [], 0, { stalled: { x: {} } }).text).toBe('needs you')
  expect(toneOf(l('idle'), [t('a', { status: status('working') }), t('b', { status: status('working') }), t('c', { status: status('working') })], 0, null).text).toBe('3 lanes working')
  expect(toneOf(l('idle'), [t('a', { status: status('working') })], 0, null).text).toBe('1 lane working')
  expect(toneOf(l('working'), [], 0, null).text).toBe('working')
  expect(toneOf(l('done'), [], 0, null).text).toBe('has news')
  expect(toneOf(l('idle'), [], 0, { decisions: [{ answer: 'yes' }] }).tone).toBe('idle')
})

it('keeps saying needs you or has news until the project is opened', () => {
  let kept = keep({}, 'p', false, 'done')
  expect(kept).toEqual({ p: 'done' })
  kept = keep(kept, 'p', false, 'blocked')
  kept = keep(kept, 'p', false, 'idle')
  expect(kept).toEqual({ p: 'blocked' })
  expect(keep(kept, 'p', false, 'done')).toBe(kept)
  expect(shown({ tone: 'idle', text: '' }, kept.p)).toEqual({ tone: 'blocked', text: 'needs you' })
  expect(shown({ tone: 'working', text: '2 lanes working' }, 'done').text).toBe('2 lanes working')
  expect(shown({ tone: 'idle', text: '' }, 'done').text).toBe('has news')
  expect(keep(kept, 'p', true, 'blocked')).toEqual({})
})
