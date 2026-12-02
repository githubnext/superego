// The sidebar's rows from what machines say: one row a project across machines, each machine's lead (the one it names
// as its own), the one the row shows (last opened, else this computer's), lanes and other threads, a stable order;
// machines offline kept, marked; what ⌘⇧[ and ⌘⇧] step through; the foot's count, words and unread, and the empty
// state's folders; a row's word, from the project's unread and its boards.
import { expect, it } from 'vitest'
import { testThread } from '@superego/sdk/testing'
import type { Project, Status, ThreadInfo } from '@superego/protocol'
import { footOf, outsideWords, projectRows, shownOthers, sidebarSteps, usedFolders, wordOf, type At, type Source } from '../src/model.ts'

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

it("makes a row a project, across machines, with each machine's lead, their lanes and other threads", () => {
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
    { machine: box, projects: [project('app', 'App', 1, { 'box-daemon': 'box-lead' }, '/home/me/app')], threads: [
      t('box-lead', { in: 'app', profile: lead, activeAt: 2 }), t('box-lane', { in: 'app', parent: 'box-lead' }),
    ] },
  ]
  const { rows, outside } = projectRows(sources, { machine: 'local', thread: 'other' }, 'created')
  expect(rows.map((r) => r.name)).toEqual(['Site', 'App'])
  const [site, app] = rows
  expect(site!.lead?.thread.id).toBe('named')
  expect(site!.lanes.map((l) => l.id)).toEqual(['lane'])
  // Another Lead thread here that the machine doesn't name isn't its lead.
  expect(site!.others.map((o) => o.thread.id)).toEqual(['other', 'newer-lead'])
  expect(site!.open).toBe(true)
  // App: no lead here, workbox's is its lead (with its lane); this computer's Lead thread one of its others.
  expect(app!.machines.map((m) => [m.label, m.path, m.lead?.thread.id])).toEqual([['Mac', '/dev/app', undefined], ['workbox', '/home/me/app', 'box-lead']])
  expect(app!.leads.map((l) => [l.machine, l.thread.id])).toEqual([['box', 'box-lead']])
  expect(app!.lead).toMatchObject({ machine: 'box', thread: { id: 'box-lead' } })
  expect(app!.lanes.map((l) => l.id)).toEqual(['box-lane'])
  expect(app!.machines[1]!.family.map((at) => at.thread.id)).toEqual(['box-lead', 'box-lane'])
  expect(app!.others.map((o) => [o.machine, o.thread.id])).toEqual([['local', 'app-lead']])
  expect(app!.open).toBe(false)
  expect(app!.offline).toBe(false)
  expect(site!.threads.map((at) => at.thread.id).sort()).toEqual(['lane', 'named', 'newer-lead', 'other', 'sub'])
  // Outside: top-level threads only, a child counted with its parent.
  expect(outside.map((at) => at.thread.id).sort()).toEqual(['loose', 'loose2'])
  expect(projectRows(sources, undefined, 'name').rows.map((r) => r.name)).toEqual(['App', 'Site'])
})

it("finds each machine's lead as it names it, and shows the one last opened, else this computer's", () => {
  const sources = (leads: Record<string, string>, settings: Project['settings'] = {}): Source[] => [
    { machine: local, projects: [project('site', 'Site', 1, leads, '/dev/site', settings)], threads: [t('mac-lead', { in: 'site', profile: lead })] },
    { machine: box, projects: [project('site', 'Site', 1, leads, '/home/site', settings)], threads: [t('box-lead', { in: 'site', profile: lead })] },
  ]
  const row = (s: Source[], recent = {}) => projectRows(s, undefined, 'created', recent).rows[0]!
  const both = sources({ 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' })
  expect(row(both).leads.map((l) => l.thread.id)).toEqual(['mac-lead', 'box-lead'])
  expect(row(both).lead).toMatchObject({ machine: 'local', thread: { id: 'mac-lead' } })
  // workbox's opened last: the row shows it, until this computer's is.
  expect(row(both, { site: { machine: 'box', thread: 'box-lead' } }).lead).toMatchObject({ machine: 'box', thread: { id: 'box-lead' } })
  expect(row(both, { site: { machine: 'local', thread: 'mac-lead' } }).lead).toMatchObject({ machine: 'local', thread: { id: 'mac-lead' } })
  // One opened last that isn't a lead (any more): this computer's.
  expect(row(both, { site: { machine: 'box', thread: 'gone' } }).lead?.thread.id).toBe('mac-lead')
  // Only workbox has one: that.
  expect(row(sources({ 'box-daemon': 'box-lead' })).lead).toMatchObject({ machine: 'box', thread: { id: 'box-lead' } })
  // One named that's gone, or from before leads were each machine's: none.
  expect(row(sources({ 'mac-daemon': 'gone' })).leads).toEqual([])
  expect(row(sources({}, { leadThread: 'mac-lead' })).lead).toBeUndefined()
})

it('keeps what a machine offline last said, marked: a project only there is offline', () => {
  const offline = { ...box, state: 'disconnected' }
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' })], threads: [t('mac-lead', { in: 'site', profile: lead })] },
    { machine: offline, projects: [project('site', 'Site', 2, { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }, '/home/site'), project('notes', 'Notes', 1, { 'box-daemon': 'notes-lead' })], threads: [
      t('box-lead', { in: 'site', profile: lead }), t('notes-lead', { in: 'notes', profile: lead }),
    ] },
  ]
  const [site, notes] = projectRows(sources, undefined, 'created').rows
  expect(site!.machines.map((m) => [m.id, m.online])).toEqual([['local', true], ['box', false]])
  expect(site!.leads.map((l) => l.thread.id)).toEqual(['mac-lead', 'box-lead'])
  expect(site!.offline).toBe(false)
  // Last opened on workbox, now offline: still the one it shows.
  expect(projectRows(sources, undefined, 'created', { site: { machine: 'box', thread: 'box-lead' } }).rows[0]!.lead?.machine).toBe('box')
  expect(notes!.offline).toBe(true)
  expect(notes!.lead).toMatchObject({ machine: 'box', thread: { id: 'notes-lead' } })
  // Without a remembered last, a reachable machine's lead first.
  const first = [{ ...sources[1]!, machine: { ...offline, id: 'local' } }, { ...sources[0]!, machine: { ...local, id: 'mac2' } }]
  expect(projectRows(first, undefined, 'created').rows.find((r) => r.id === 'site')!.lead?.machine).toBe('mac2')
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

it("steps through each machine's lead in an open project on several, never a machine's lead conversation", () => {
  const leads = { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, leads), project('tuna', 'Tuna', 1, { 'mac-daemon': 'tuna-lead' })], threads: [
      t('mac-lead', { in: 'site' }), t('side', { in: 'site' }), t('tuna-lead', { in: 'tuna' }),
    ] },
    { machine: box, projects: [project('site', 'Site', 2, leads), project('tuna', 'Tuna', 1, { 'mac-daemon': 'tuna-lead' })], threads: [
      t('box-lead', { in: 'site' }), t('box-lane', { in: 'site', parent: 'box-lead' }),
    ] },
  ]
  const steps = (selection?: { machine: string; thread: string }, recent = {}) => {
    const { threads, at } = sidebarSteps(projectRows(sources, selection, 'created', recent).rows, undefined, selection)
    return [threads.map((s) => `${s.machine}/${s.thread}`), at]
  }
  // Closed: the one each row shows (last opened, else this computer's).
  expect(steps()).toEqual([['local/mac-lead', 'local/tuna-lead'], undefined])
  expect(steps(undefined, { site: { machine: 'box', thread: 'box-lead' } })).toEqual([['box/box-lead', 'local/tuna-lead'], undefined])
  // Open: each machine's, then its others. Tuna, open, has no lead on workbox: no step for it.
  expect(steps({ machine: 'local', thread: 'mac-lead' })).toEqual([['local/mac-lead', 'box/box-lead', 'local/side', 'local/tuna-lead'], undefined])
  expect(steps({ machine: 'local', thread: 'tuna-lead' })).toEqual([['local/mac-lead', 'local/tuna-lead'], undefined])
  // A lane of workbox's lead: under that lead.
  expect(steps({ machine: 'box', thread: 'box-lane' })).toEqual([['local/mac-lead', 'box/box-lead', 'local/side', 'local/tuna-lead'], 1])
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
  expect(wordOf({ leads: [], threads: [] }, [])).toEqual({ tone: 'none', text: 'new' })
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
  // A side thread unread in a project without a lead says so over "new".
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
  expect([outsideWords(1), outsideWords(8)]).toEqual(['1 thread outside projects', '8 outside projects'])
  expect(footOf([at(t('s', { status: { state: 'blocked', kind: 'auth' } }))])).toEqual({ count: 1, unread: 0 })
})
