// The sidebar's rows from what machines say: one row a project across machines, its lead (the one its first machine
// names as its own), lanes and other threads, a stable order; the foot's count and unread, and the empty state's
// folders; a row's word, from the project's unread and its board.
import { expect, it } from 'vitest'
import { testThread } from '@superego/sdk/testing'
import type { Project, Status, ThreadInfo } from '@superego/protocol'
import { footOf, projectRows, shownOthers, sidebarSteps, usedFolders, wordOf, type At, type Source } from '../src/model.ts'

/** A project; `leads`: each machine's lead, by its daemon's id. */
const project = (id: string, name: string, createdAt: number, leads: Record<string, string> = {}, path = `/dev/${id}`, settings: Project['settings'] = {}): Project => ({
  id, name, settings, createdAt, updatedAt: createdAt, paths: [path],
  ...(Object.keys(leads).length ? { machineSettings: Object.fromEntries(Object.entries(leads).map(([machine, thread]) => [machine, { leadThread: thread }])) } : {}),
})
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
const local = { id: 'local', label: 'Mac', machine: { id: 'mac-daemon' } }
const box = { id: 'box', label: 'workbox', machine: { id: 'box-daemon' } }

it('makes a row a project, across machines, with this machine\'s lead, its lanes and other threads', () => {
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, { 'mac-daemon': 'named' }), project('app', 'App', 1, { 'box-daemon': 'box-lead' })], threads: [
      t('named', { in: 'site', title: 'The lead' }),
      t('newer-lead', { in: 'site', profile: lead, createdAt: 5 }),
      t('lane', { in: 'site', parent: 'named', status: status('working') }),
      t('sub', { in: 'site', parent: 'lane' }),
      t('other', { in: 'site', activeAt: 9 }),
      t('loose'), t('loose2'), t('loose-child', { parent: 'loose' }),
      t('app-lead', { in: 'app', profile: lead, createdAt: 3 }),
    ] },
    { machine: box, projects: [project('app', 'App', 1, { 'box-daemon': 'box-lead' }, '/home/me/app')], threads: [t('box-lead', { in: 'app', profile: lead, activeAt: 2 })] },
  ]
  const { rows, outside } = projectRows(sources, { machine: 'local', thread: 'other' }, 'created')
  expect(rows.map((r) => r.name)).toEqual(['Site', 'App'])
  const [site, app] = rows
  expect(site!.lead?.thread.id).toBe('named')
  expect(site!.lanes.map((l) => l.id)).toEqual(['lane'])
  // Another Lead thread here that the machine doesn't name isn't its lead.
  expect(site!.others.map((o) => o.thread.id)).toEqual(['other', 'newer-lead'])
  expect(site!.open).toBe(true)
  // App's lead is workbox's, not this computer's: none here (its lead conversation), workbox's among the others.
  expect(app!.lead).toBeUndefined()
  expect(app!.others.map((o) => [o.machine, o.thread.id])).toEqual([['box', 'box-lead'], ['local', 'app-lead']])
  expect(app!.machines.map((m) => m.label)).toEqual(['Mac', 'workbox'])
  expect(app!.open).toBe(false)
  expect(site!.threads.map((at) => at.thread.id).sort()).toEqual(['lane', 'named', 'newer-lead', 'other', 'sub'])
  // Outside: top-level threads only, a child counted with its parent.
  expect(outside.map((at) => at.thread.id).sort()).toEqual(['loose', 'loose2'])
  expect(projectRows(sources, undefined, 'name').rows.map((r) => r.name)).toEqual(['App', 'Site'])
})

it("finds a project's lead on its first machine only, as that machine names it", () => {
  const sources = (leads: Record<string, string>, settings: Project['settings'] = {}): Source[] => [
    { machine: local, projects: [project('site', 'Site', 1, leads, '/dev/site', settings)], threads: [t('mac-lead', { in: 'site', profile: lead })] },
    { machine: box, projects: [project('site', 'Site', 1, leads, '/home/site', settings)], threads: [t('box-lead', { in: 'site', profile: lead })] },
  ]
  const leadOn = (s: Source[]) => projectRows(s, undefined, 'created').rows[0]!.lead
  expect(leadOn(sources({ 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }))).toMatchObject({ machine: 'local', thread: { id: 'mac-lead' } })
  // Only workbox has one: none here.
  expect(leadOn(sources({ 'box-daemon': 'box-lead' }))).toBeUndefined()
  // One named that's gone, or from before leads were each machine's: none.
  expect(leadOn(sources({ 'mac-daemon': 'gone' }))).toBeUndefined()
  expect(leadOn(sources({}, { leadThread: 'mac-lead' }))).toBeUndefined()
  // A project only on workbox: workbox's.
  expect(leadOn(sources({ 'box-daemon': 'box-lead' }).slice(1))).toMatchObject({ machine: 'box', thread: { id: 'box-lead' } })
})

it('steps through the leads and the open project\'s threads as shown; a lane stands under its lead', () => {
  const sources: Source[] = [{ machine: local, projects: [project('site', 'Site', 2, { 'mac-daemon': 'site-lead' }), project('app', 'App', 1), project('tuna', 'Tuna', 0, { 'mac-daemon': 'tuna-lead' })], threads: [
    t('site-lead', { in: 'site' }), t('lane', { in: 'site', parent: 'site-lead' }),
    ...[1, 2, 3, 4, 5].map((n) => t(`other${n}`, { in: 'site', activeAt: 10 - n })),
    t('app-plain', { in: 'app' }),
    t('tuna-lead', { in: 'tuna' }),
  ] }]
  const ids = (steps: { threads: { thread: string }[]; at?: number }) => [steps.threads.map((s) => s.thread), steps.at]
  const on = (thread: string) => ({ machine: 'local', thread })
  const rows = (selection?: { machine: string; thread: string }) => projectRows(sources, selection, 'created').rows
  // Nothing open: the leads (App has none: its row opens its lead conversation, not a step); its plain thread isn't shown.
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

const at = (thread: ThreadInfo, machine = 'local'): At => ({ machine, thread })

it("says what a project's row says: its unread and its board, else what its leads and lanes do", () => {
  const leadThread = (state: Status['state']) => at(t('l', { status: status(state) }))
  const word = (lead: At | undefined, rest: ThreadInfo[] = [], boards: Parameters<typeof wordOf>[1] = [], shown?: { machine: string; thread: string }) =>
    wordOf({ leads: lead ? [lead] : [], threads: [...(lead ? [lead] : []), ...rest.map((r) => at(r))] }, boards, shown).text
  // A lane is quiet: its lead hears how it ends.
  const lane = (state: Status['state'], id = 'lane') => t(id, { parent: 'l', quiet: true, status: status(state) })
  expect(wordOf({ leads: [], threads: [] }, [])).toEqual({ tone: 'none', text: 'no lead yet' })
  // Needs you: the lead asks or failed, a lane asks, the board has an open decision or a stall.
  expect(word(leadThread('blocked'))).toBe('needs you')
  expect(word(leadThread('error'))).toBe('needs you')
  expect(word(leadThread('idle'), [lane('blocked')])).toBe('needs you')
  expect(word(leadThread('idle'), [], [{ decisions: [{ answer: 'yes' }, {}] }])).toBe('needs you')
  expect(word(leadThread('idle'), [], [{ stalled: { x: {} } }])).toBe('needs you')
  expect(word(leadThread('idle'), [], [{ decisions: [{ answer: 'yes' }] }])).toBe('')
  // Has news: the lead finished, or a side thread did, unseen; before lanes at work.
  expect(word(leadThread('done'))).toBe('has news')
  expect(word(leadThread('idle'), [t('side', { status: status('done') })])).toBe('has news')
  expect(word(leadThread('idle'), [t('side', { status: status('error') })])).toBe('needs you')
  expect(word(leadThread('done'), [lane('working')])).toBe('has news')
  // Seen (the one shown), it's not news.
  expect(word(leadThread('done'), [], [], { machine: 'local', thread: 'l' })).toBe('')
  // A side thread unread in a project without a lead says so over "no lead yet".
  expect(wordOf({ leads: [], threads: [at(t('side', { status: status('done') }))] }, []).text).toBe('has news')
  // At work: lanes, then the lead.
  expect(word(leadThread('idle'), [lane('working', 'a'), lane('working', 'b'), lane('working', 'c')])).toBe('3 lanes working')
  expect(word(leadThread('idle'), [lane('working')])).toBe('1 lane working')
  expect(word(leadThread('working'))).toBe('working')
  expect(word(leadThread('idle'))).toBe('')
  // Across leads: the most pressing.
  expect(wordOf({ leads: [at(t('l')), at(t('l2', { status: status('blocked') }), 'box')], threads: [at(t('l')), at(t('l2', { status: status('blocked') }), 'box')] }, []).text).toBe('needs you')
})

it("doesn't say needs you for a quiet lane's failure, which is its lead's to report", () => {
  const lead = at(t('l', { status: status('idle') }))
  const failed = at(t('lane', { parent: 'l', quiet: true, status: status('error') }))
  expect(wordOf({ leads: [lead], threads: [lead, failed] }, [null])).toEqual({ tone: 'idle', text: '' })
  // The lead heard and reported: its answer is the news.
  const told = at(t('l', { status: status('done') }))
  expect(wordOf({ leads: [told], threads: [told, failed] }, [null])).toEqual({ tone: 'done', text: 'has news' })
})

it('counts the threads outside projects and their unread, marked as the most pressing one', () => {
  const outside = [at(t('a', { status: status('done') })), at(t('b', { status: status('idle') })), at(t('c', { status: status('error') }))]
  expect(footOf([])).toEqual({ count: 0, unread: 0 })
  expect(footOf([outside[1]!])).toEqual({ count: 1, unread: 0 })
  expect(footOf(outside)).toEqual({ count: 3, unread: 2, shape: 'error' })
  expect(footOf([...outside, at(t('d', { status: { state: 'blocked', kind: 'question' } }))])).toEqual({ count: 4, unread: 3, shape: 'question' })
  // The one shown is being seen.
  expect(footOf(outside, { machine: 'local', thread: 'c' })).toEqual({ count: 3, unread: 1, shape: 'done' })
  // Waiting for sign-in isn't unread.
  expect(footOf([at(t('s', { status: { state: 'blocked', kind: 'auth' } }))])).toEqual({ count: 1, unread: 0 })
})
