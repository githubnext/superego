// The sidebar's rows (renderer/sidebar/model.ts) from what machines say: one row a project across machines, each machine's lead (the one it names
// as its own), the one the row shows (last opened, else this computer's), lanes and other threads, a stable order;
// machines offline kept, marked; what ⌘⇧[ and ⌘⇧] step through; Superego's row's count, words and unread, and the empty
// state's folders; a row's word, from the project's unread and its boards.
import { expect, it } from 'vitest'
import { testThread } from '../../sdk/src/testing.ts'
import type { Project, Status, ThreadInfo } from '@superegotools/protocol'
import { draftedRow, focusOn, foldable, INACTIVE, inactive, footOf, initials, outsideWords, PINNED, pinnedRows, projectRows, rowWord, seatOf, several, shownPinned, shownRows, sidebarSteps, threadFold, treeLines, under, usedFolders, wordOf, type At, type Line, type Source } from '../src/renderer/sidebar/model.ts'
import { footLines } from '../src/renderer/sidebar/foot-model.ts'

/** A project; `leads`: each machine's lead, by its daemon's id. */
const project = (id: string, name: string, createdAt: number, leads: Record<string, string> = {}, path = `/dev/${id}`, settings: Project['settings'] = {}): Project => ({
  id, name, settings, createdAt, updatedAt: createdAt, paths: [path],
  ...(Object.keys(leads).length ? { conversations: leads } : {}), conversationProfile: 'lead',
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
  // Another Lead thread here that the machine doesn't name isn't its lead. Newest first, by when they started.
  expect(site!.others.map((o) => o.thread.id)).toEqual(['newer-lead', 'other'])
  expect(site!.children.get('local/named')?.map((o) => o.thread.id)).toEqual(['lane'])
  expect(site!.children.get('local/lane')?.map((o) => o.thread.id)).toEqual(['sub'])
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

it("steps through each project's lead, its lanes and all its threads, newest first", () => {
  const sources: Source[] = [{ machine: local, projects: [project('site', 'Site', 2, { 'mac-daemon': 'site-lead' }), project('app', 'App', 1), project('tuna', 'Tuna', 0, { 'mac-daemon': 'tuna-lead' })], threads: [
    t('site-lead', { in: 'site' }), t('lane', { in: 'site', parent: 'site-lead' }),
    // Started in turn; the oldest last active: the order is when they started, not what they did since.
    ...[1, 2, 3, 4, 5].map((n) => t(`other${n}`, { in: 'site', createdAt: 10 - n, activeAt: n === 5 ? 99 : 1 })),
    t('app-plain', { in: 'app' }),
    t('tuna-lead', { in: 'tuna' }),
  ] }]
  const ids = (steps: { threads: { thread: string }[]; at?: number }) => [steps.threads.map((s) => s.thread), steps.at]
  const on = (thread: string) => ({ machine: 'local', thread })
  const rows = (selection?: { machine: string; thread: string }) => projectRows(sources, selection, 'created').rows
  const all = ['site-lead', 'lane', 'other1', 'other2', 'other3', 'other4', 'other5', 'app-plain', 'tuna-lead']
  // Every project's threads, open or not (App has no lead: its row opens its lead conversation, not a step).
  expect(ids(sidebarSteps(rows(), undefined))).toEqual([all, undefined])
  expect(ids(sidebarSteps(rows(on('other5')), on('other5')))).toEqual([all, undefined])
  // A lane: where it shows, under its lead.
  expect(ids(sidebarSteps(rows(on('lane')), on('lane')))).toEqual([all, undefined])
})

it("steps through Superego's threads at the foot last, as its lines show them, not a machine offline's", () => {
  const sources: Source[] = [{ machine: local, projects: [project('site', 'Site', 2, { 'mac-daemon': 'site-lead' })], threads: [
    t('site-lead', { in: 'site' }), t('loose', {}), t('loose-kid', { parent: 'loose' }),
  ] }]
  const { rows, outside, outsideUnder } = projectRows(sources, undefined, 'created')
  const lines = footLines(outside, true, 10, undefined, outsideUnder).lines
  const away = { at: { ...lines[0]!.at, machine: 'box', offline: true as const }, depth: 0, lead: false, folded: false }
  expect(sidebarSteps(rows, undefined, new Set(), [], [...lines, away]).threads.map((s) => s.thread)).toEqual(['site-lead', 'loose', 'loose-kid'])
  // Folded, none of them: no lines, no steps.
  expect(sidebarSteps(rows, undefined, new Set(), [], footLines(outside, false, 10, undefined, outsideUnder).lines).threads.map((s) => s.thread)).toEqual(['site-lead'])
})

it("steps through each machine's lead of a project on several, never a machine's lead conversation", () => {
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
    const { threads, at } = sidebarSteps(projectRows(sources, selection, 'created', recent).rows, selection)
    return [threads.map((s) => `${s.machine}/${s.thread}`), at]
  }
  // Each machine's lead, this computer's first, whichever was last opened; then its others. Tuna has a folder on
  // workbox but runs only here: its row, its lead.
  const all = ['local/mac-lead', 'box/box-lead', 'box/box-lane', 'local/side', 'local/tuna-lead']
  expect(steps()).toEqual([all, undefined])
  expect(steps(undefined, { site: { machine: 'box', thread: 'box-lead' } })).toEqual([all, undefined])
  // A lane of workbox's lead: where it shows, under that lead.
  expect(steps({ machine: 'box', thread: 'box-lane' })).toEqual([all, undefined])
})

it("skips a machine offline's leads and threads when stepping", () => {
  const leads = { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, leads)], threads: [t('mac-lead', { in: 'site' }), t('side', { in: 'site' })] },
    { machine: { ...box, state: 'disconnected' }, projects: [project('site', 'Site', 2, leads)], threads: [t('box-lead', { in: 'site' }), t('box-side', { in: 'site' })] },
  ]
  const { threads } = sidebarSteps(projectRows(sources, undefined, 'created').rows, undefined)
  expect(threads.map((s) => `${s.machine}/${s.thread}`)).toEqual(['local/mac-lead', 'local/side'])
})

it("never makes a thread its machine's lead for being shown: a top-level one on the conversation profile the machine doesn't name stays with the others", () => {
  // ⌘N on Lead, or one from before the last conversation was archived: the machine names none.
  const sources = (named: Record<string, string>): Source[] => [{ machine: local, projects: [project('site', 'Site', 1, named)], threads: [
    t('plain', { in: 'site', profile: lead, createdAt: 2 }), t('older', { in: 'site', profile: lead }),
  ] }]
  for (const shown of [undefined, { machine: 'local', thread: 'plain' }, { machine: 'local', thread: 'older' }]) {
    const [row] = projectRows(sources({}), shown, 'created').rows
    expect(row!.lead).toBeUndefined()
    expect(row!.others.map((o) => o.thread.id)).toEqual(['plain', 'older'])
    // Named: that one, whatever's shown.
    const [named] = projectRows(sources({ 'mac-daemon': 'older' }), shown, 'created').rows
    expect(named!.lead?.thread.id).toBe('older')
    expect(named!.others.map((o) => o.thread.id)).toEqual(['plain'])
  }
})

it("says a project whose leads are all on machines offline is there, not new", () => {
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 1, { 'box-daemon': 'box-lead' })], threads: [] },
    { machine: { ...box, state: 'disconnected' }, projects: [project('site', 'Site', 1, { 'box-daemon': 'box-lead' }, '/home/site')], threads: [t('box-lead', { in: 'site', profile: lead })] },
  ]
  const [row] = projectRows(sources, undefined, 'created').rows
  expect(row!.offline).toBe(false)
  expect(rowWord(row!)).toEqual({ tone: 'none', text: 'workbox · offline' })
  // Back online: its lead's word; no lead anywhere: new.
  const back = projectRows([sources[0]!, { ...sources[1]!, machine: box }], undefined, 'created').rows[0]!
  expect(rowWord(back)).toEqual({ tone: 'idle', text: '' })
  expect(rowWord(projectRows([{ ...sources[0]!, projects: [project('site', 'Site', 1)] }], undefined, 'created').rows[0]!)).toEqual({ tone: 'none', text: 'Not started' })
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

it("says what a project's row says: its unread and what waits on you, else what its leads and lanes do", () => {
  const leadThread = (state: Status['state'], waiting?: unknown) => at(t('l', { status: status(state), ...(waiting === undefined ? {} : { facts: { waiting: waiting as never } }) }))
  const word = (lead: At | undefined, rest: ThreadInfo[] = [], shown?: { machine: string; thread: string }) =>
    wordOf({ leads: lead ? [lead] : [], threads: [...(lead ? [lead] : []), ...rest.map((r) => at(r))] }, shown).text
  // A lane is quiet: its lead hears how it ends.
  const lane = (state: Status['state'], id = 'lane') => t(id, { parent: 'l', quiet: true, status: status(state) })
  expect(wordOf({ leads: [], threads: [] })).toEqual({ tone: 'none', text: 'Not started' })
  // Needs you: the lead asks or failed, a lane asks, something waits on you in a thread (facts.waiting).
  expect(word(leadThread('blocked'))).toBe('needs you')
  expect(word(leadThread('error'))).toBe('needs you')
  expect(word(leadThread('idle'), [lane('blocked')])).toBe('needs you')
  expect(word(leadThread('idle', 2))).toBe('needs you')
  expect(word(leadThread('idle'), [t('lane', { parent: 'l', quiet: true, status: status('idle'), facts: { waiting: 1 } })])).toBe('needs you')
  // Seen, what waits is still waiting.
  expect(word(leadThread('idle', 1), [], { machine: 'local', thread: 'l' })).toBe('needs you')
  // Nothing waiting, or what isn't a count: quiet.
  expect(word(leadThread('idle', 0))).toBe('')
  expect(word(leadThread('idle', 'yes'))).toBe('')
  // Has news: the lead finished, or a side thread did, unseen; before lanes at work.
  expect(word(leadThread('done'))).toBe('unread')
  expect(word(leadThread('idle'), [t('side', { status: status('done') })])).toBe('unread')
  expect(word(leadThread('idle'), [t('side', { status: status('error') })])).toBe('needs you')
  expect(word(leadThread('done'), [lane('working')])).toBe('unread')
  // Seen (the one shown), it's not news.
  expect(word(leadThread('done'), [], { machine: 'local', thread: 'l' })).toBe('')
  // A side thread unread in a project not started says so over "Not started".
  expect(wordOf({ leads: [], threads: [at(t('side', { status: status('done') }))] }).text).toBe('unread')
  // At work: lanes, then the lead.
  expect(word(leadThread('idle'), [lane('working', 'a'), lane('working', 'b'), lane('working', 'c')])).toBe('3 lanes working')
  expect(word(leadThread('idle'), [lane('working')])).toBe('1 lane working')
  expect(word(leadThread('working'))).toBe('working')
  expect(word(leadThread('idle'))).toBe('')
  // Across leads: the most pressing.
  expect(wordOf({ leads: [at(t('l')), at(t('l2', { status: status('blocked') }), 'box')], threads: [at(t('l')), at(t('l2', { status: status('blocked') }), 'box')] }).text).toBe('needs you')
})

it("doesn't say needs you for a quiet lane's failure, which is its lead's to report", () => {
  const lead = at(t('l', { status: status('idle') }))
  const failed = at(t('lane', { parent: 'l', quiet: true, status: status('error') }))
  expect(wordOf({ leads: [lead], threads: [lead, failed] })).toEqual({ tone: 'idle', text: '' })
  // The lead heard and reported: its answer is the news.
  const told = at(t('l', { status: status('done') }))
  expect(wordOf({ leads: [told], threads: [told, failed] })).toEqual({ tone: 'done', text: 'unread' })
  // The lead quiet, but counting the failure as waiting on you: it needs you.
  const counted = at(t('l', { status: status('idle'), facts: { waiting: 1 } }))
  expect(wordOf({ leads: [counted], threads: [counted, failed] })).toEqual({ tone: 'blocked', text: 'needs you' })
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
  expect([outsideWords(1), outsideWords(8)]).toEqual(['1 thread', '8 threads'])
  expect(footOf([at(t('s', { status: { state: 'blocked', kind: 'auth' } }))])).toEqual({ count: 1, unread: 0 })
})

it('counts a project as on several machines only where it runs on more than one: a lead or a thread on each, not a folder', () => {
  const both = (projects: ReturnType<typeof project>[], here: ThreadInfo[], there: ThreadInfo[]): Source[] => [
    { machine: local, projects, threads: here }, { machine: box, projects, threads: there },
  ]
  const app = project('app', 'App', 1)
  const row = (sources: Source[]) => projectRows(sources, undefined, 'created').rows[0]!
  // Folders on both, nothing running: one, this computer's.
  expect(several(row(both([app], [], [])))).toBe(false)
  expect(seatOf(row(both([app], [], [])))?.id).toBe('local')
  // A thread only on workbox: workbox's, named by its chip.
  const remote = row(both([app], [], [t('far', { in: 'app' })]))
  expect([several(remote), remote.running.map((m) => m.id), seatOf(remote)?.id]).toEqual([false, ['box'], 'box'])
  // Threads on both, though no lead anywhere: several.
  const split = row(both([app], [t('near', { in: 'app' })], [t('far', { in: 'app' })]))
  expect([several(split), split.running.map((m) => m.id)]).toEqual([true, ['local', 'box']])
  expect(under(split, new Set(), undefined).filter((l) => l.lead)).toEqual([])
  // A lead on one, a thread on the other: several, a line for the lead.
  const led = row(both([project('app', 'App', 1, { 'box-daemon': 'box-lead' })], [t('near', { in: 'app' })], [t('box-lead', { in: 'app' })]))
  expect(several(led)).toBe(true)
  expect(under(led, new Set(), undefined).filter((l) => l.lead).map((l) => l.at.thread.id)).toEqual(['box-lead'])
})

it('folds a project to its row, keeping the thread shown in sight, and steps past what it hides', () => {
  const leads = { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, leads), project('tuna', 'Tuna', 1, { 'mac-daemon': 'tuna-lead' }), project('app', 'App', 0)], threads: [
      t('mac-lead', { in: 'site' }), t('side', { in: 'site' }), t('tuna-lead', { in: 'tuna' }), t('tuna-side', { in: 'tuna' }),
    ] },
    { machine: box, projects: [project('site', 'Site', 2, leads)], threads: [t('box-lead', { in: 'site' }), t('box-lane', { in: 'site', parent: 'box-lead' })] },
  ]
  const folded = new Set(['site', 'tuna'])
  const rows = (selection?: { machine: string; thread: string }) => projectRows(sources, selection, 'created').rows
  const [site, tuna, app] = rows()
  expect([foldable(site!), foldable(tuna!), foldable(app!)]).toEqual([true, true, false])
  expect(under(site!, folded, undefined)).toEqual([])
  // Shown, a thread under the fold stays in sight.
  const shown = { machine: 'box', thread: 'box-lead' }
  expect(under(rows(shown)[0]!, folded, shown).map((l) => [l.at.thread.id, l.lead])).toEqual([['box-lead', true]])
  const steps = (selection?: { machine: string; thread: string }, recent = {}) => {
    const { threads, at } = sidebarSteps(projectRows(sources, selection, 'created', recent).rows, selection, folded)
    return [threads.map((s) => `${s.machine}/${s.thread}`), at]
  }
  // A folded row is the lead it opens; nothing it hides is a step.
  expect(steps()).toEqual([['local/mac-lead', 'local/tuna-lead'], undefined])
  expect(steps(undefined, { site: shown })).toEqual([['box/box-lead', 'local/tuna-lead'], undefined])
  // The one shown under a fold is a step where it shows, a lane too.
  expect(steps({ machine: 'local', thread: 'side' })).toEqual([['local/mac-lead', 'local/side', 'local/tuna-lead'], undefined])
  expect(steps({ machine: 'box', thread: 'box-lane' }, { site: shown })).toEqual([['box/box-lead', 'box/box-lane', 'local/tuna-lead'], undefined])
})

it('names a machine in two letters: its first two, or a name of words their initials', () => {
  expect(['workbox', 'mbp', 'old box', 'build-server', 'x', 'Æble'].map((label) => initials(label))).toEqual(['wo', 'mb', 'ob', 'bs', 'x', 'Æb'])
})

it("tells two machines' chips apart: the first letter and the next that differs from the other's", () => {
  const labels = ['Mac', 'workbox', 'workstation', 'Workshop', 'mbp', 'old box', 'old bin', 'work']
  expect(labels.map((label) => initials(label, labels))).toEqual(['Ma', 'wb', 'wt', 'Wh', 'mb', 'oo', 'oi', 'wo'])
  // Without a clash, the plain two letters, whatever else there is.
  expect(initials('workbox', ['Mac', 'workbox'])).toBe('wo')
})

it('lists the pinned in the order they were pinned, each where it is, and steps through them first, each thread once', () => {
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, { 'mac-daemon': 'site-lead' }), project('tuna', 'Tuna', 1, { 'mac-daemon': 'tuna-lead' })], threads: [
      t('site-lead', { in: 'site' }), t('lane', { in: 'site', parent: 'site-lead' }), t('side', { in: 'site' }), t('tuna-lead', { in: 'tuna' }), t('loose'),
    ] },
    { machine: { ...box, state: 'disconnected' }, projects: [], threads: [t('far', { in: 'site' })] },
  ]
  const pins = [{ machine: 'local', thread: 'tuna-lead' }, { machine: 'local', thread: 'gone' }, { machine: 'local', thread: 'loose' }, { machine: 'box', thread: 'far' }, { machine: 'local', thread: 'side' }]
  const rows = (selection?: { machine: string; thread: string }) => projectRows(sources, selection, 'created').rows
  const pinned = pinnedRows(sources, rows(), pins)
  // A pin whose thread isn't listed is left out; each says where it is (a project's name, else its folder's), and
  // whether the window reaches it.
  expect(pinned.map((p) => [p.thread.id, p.where, p.online])).toEqual([['tuna-lead', 'Tuna', true], ['loose', 'tmp', true], ['far', 'Site', false], ['side', 'Site', true]])
  const steps = (selection?: { machine: string; thread: string }, folded: ReadonlySet<string> = new Set()) => {
    const { threads, at } = sidebarSteps(rows(selection), selection, folded, pinned)
    return [threads.map((s) => s.thread), at]
  }
  // The pinned first (not the one offline), then the projects without them again: a pinned thread keeps its place among the pinned.
  expect(steps()).toEqual([['tuna-lead', 'loose', 'side', 'site-lead', 'lane'], undefined])
  // From a pinned thread selected, nothing is "under" anything.
  expect(steps({ machine: 'local', thread: 'side' })).toEqual([['tuna-lead', 'loose', 'side', 'site-lead', 'lane'], undefined])
  // A lane: under its lead, past the pinned.
  expect(steps({ machine: 'local', thread: 'lane' })).toEqual([['tuna-lead', 'loose', 'side', 'site-lead', 'lane'], undefined])
  // Pinned folded: none of them, but the thread shown, if it's one; those then under their projects again.
  expect(steps(undefined, new Set([PINNED]))).toEqual([['site-lead', 'lane', 'side', 'tuna-lead'], undefined])
  expect(steps({ machine: 'local', thread: 'loose' }, new Set([PINNED]))).toEqual([['loose', 'site-lead', 'lane', 'side', 'tuna-lead'], undefined])
  expect(shownPinned(pinned, new Set([PINNED]), { machine: 'local', thread: 'loose' }).map((p) => p.thread.id)).toEqual(['loose'])
})

it('puts idle projects (no threads, as last heard) after the rest, in the order picked, wherever the machines are, and steps through them after', () => {
  const sources = (state: string): Source[] => [
    { machine: local, projects: [project('new', 'Aardvark', 9), project('site', 'Site', 2, { 'mac-daemon': 'site-lead' }), project('far', 'Far', 5), project('tuna', 'Tuna', 1)], threads: [
      t('site-lead', { in: 'site' }), t('tuna-side', { in: 'tuna' }),
    ] },
    { machine: { ...box, state }, projects: [project('far', 'Far', 5, { 'box-daemon': 'far-lead' })], threads: [t('far-lead', { in: 'far' })] },
  ]
  const rows = (sort: 'created' | 'name', state = 'disconnected') => projectRows(sources(state), undefined, sort).rows
  // Far's threads are on workbox, offline: as last heard, it has some, so it isn't idle; it stays put as workbox comes back.
  expect(rows('created').map((r) => [r.id, r.idle])).toEqual([['far', false], ['site', false], ['tuna', false], ['new', true]])
  expect(rows('created', 'connected').map((r) => [r.id, r.idle])).toEqual(rows('created').map((r) => [r.id, r.idle]))
  expect(rows('name').map((r) => r.id)).toEqual(['far', 'site', 'tuna', 'new'])
  // A lead or any thread open is enough: Tuna, with one thread and no lead, isn't idle either.
  expect(sidebarSteps(rows('created'), undefined).threads.map((s) => s.thread)).toEqual(['site-lead', 'tuna-side'])
  expect(sidebarSteps(rows('created', 'connected'), undefined).threads.map((s) => s.thread)).toEqual(['far-lead', 'site-lead', 'tuna-side'])
})

it('leaves the inactive out under a folded Inactive, but the pinned and the one open or drafted', () => {
  const sources: Source[] = [{ machine: local, projects: [project('site', 'Site', 3, { 'mac-daemon': 'site-lead' }), project('new', 'New', 2), project('old', 'Old', 1), project('kept', 'Kept', 0)], threads: [t('site-lead', { in: 'site' })] }]
  const rows = projectRows(sources, undefined, 'created', {}, ['kept']).rows
  expect(rows.filter(inactive).map((r) => r.id)).toEqual(['new', 'old'])
  // Unfolded, every row; folded, the inactive gone, the pinned idle one kept.
  expect(shownRows(rows, new Set()).map((r) => r.id)).toEqual(['kept', 'site', 'new', 'old'])
  expect(shownRows(rows, new Set([INACTIVE])).map((r) => r.id)).toEqual(['kept', 'site'])
  // Its empty conversation shown (a draft in its folder, on its machine): it stays in sight.
  const drafted = draftedRow(rows, { machine: 'local', cwd: '/dev/old', conversation: true })
  expect(drafted?.id).toBe('old')
  expect(draftedRow(rows, { machine: 'local', cwd: '/dev/old' })).toBeUndefined()
  expect(draftedRow(rows, { machine: 'box', cwd: '/dev/old', conversation: true })).toBeUndefined()
  expect(shownRows(rows, new Set([INACTIVE]), drafted?.id).map((r) => r.id)).toEqual(['kept', 'site', 'old'])
  // Stepping goes through what's shown: the folded away aren't there.
  expect(sidebarSteps(shownRows(rows, new Set([INACTIVE])), undefined, new Set([INACTIVE])).threads.map((s) => s.thread)).toEqual(['site-lead'])
})

/** What a row shows under it, as `[thread, depth]` (a lead's line `lead:` before it; folded, `+` after it). */
const drawn = (lines: Line[]) => lines.map((l) => `${l.lead ? 'lead:' : ''}${l.at.thread.id}${l.folded ? '+' : ''} ${l.depth}`)

it("nests a lead's lanes under it, newest first, and what any thread started under that one, leaving the archived out", () => {
  const sources: Source[] = [{ machine: local, projects: [project('site', 'Site', 1, { 'mac-daemon': 'lead' })], threads: [
    t('lead', { in: 'site', profile: lead }),
    t('lane-old', { in: 'site', parent: 'lead', createdAt: 2 }), t('lane-new', { in: 'site', parent: 'lead', createdAt: 4 }),
    t('sub', { in: 'site', parent: 'lane-old', createdAt: 3 }),
    t('gone', { in: 'site', parent: 'lead', createdAt: 5, archived: true }),
    t('side', { in: 'site', createdAt: 6 }), t('side-child', { in: 'site', parent: 'side', createdAt: 7 }),
    // Started by a thread of another project: on its own here.
    t('stray', { in: 'site', parent: 'elsewhere', createdAt: 1 }),
    // A loop of parents, none of them first: on their own.
    t('loop-a', { in: 'site', parent: 'loop-b', createdAt: 0 }), t('loop-b', { in: 'site', parent: 'loop-a', createdAt: 0 }),
  ] }]
  const row = projectRows(sources, undefined, 'created').rows[0]!
  expect(several(row)).toBe(false)
  // On one machine the row is its lead: its lanes a step in, before its other threads.
  expect(drawn(under(row, new Set(), undefined))).toEqual([
    'lane-new 0', 'lane-old 0', 'sub 1', 'side 0', 'side-child 1', 'stray 0', 'loop-a 0', 'loop-b 1',
  ])
  expect(row.threads.some((at) => at.thread.id === 'gone')).toBe(false)
  // Steps go the same way, after the row's lead.
  expect(sidebarSteps([row], undefined).threads.map((s) => s.thread)).toEqual(['lead', 'lane-new', 'lane-old', 'sub', 'side', 'side-child', 'stray', 'loop-a', 'loop-b'])
})

it("nests each machine's lanes under that machine's lead line on several, and folds a lead's lanes, keeping the one shown", () => {
  const leads = { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 1, leads)], threads: [
      t('mac-lead', { in: 'site' }), t('mac-lane', { in: 'site', parent: 'mac-lead' }), t('side', { in: 'site' }),
    ] },
    // workbox's ids may be this computer's too: a thread is its machine's.
    { machine: box, projects: [project('site', 'Site', 1, leads)], threads: [
      t('box-lead', { in: 'site' }), t('box-lane', { in: 'site', parent: 'box-lead', createdAt: 2 }), t('mac-lane', { in: 'site', parent: 'box-lead', title: 'twin' }),
    ] },
  ]
  const rows = (selection?: { machine: string; thread: string }) => projectRows(sources, selection, 'created').rows
  const [row] = rows()
  expect(drawn(under(row!, new Set(), undefined))).toEqual(['lead:mac-lead 0', 'mac-lane 1', 'lead:box-lead 0', 'box-lane 1', 'mac-lane 1', 'side 0'])
  expect(under(row!, new Set(), undefined).map((l) => l.fold)).toEqual([threadFold({ machine: 'local', thread: t('mac-lead') }), undefined, 'thread:box/box-lead', undefined, undefined, undefined])
  // workbox's lead folded: its line, its lanes out of sight; not stepped through.
  const folded = new Set(['thread:box/box-lead'])
  expect(drawn(under(row!, folded, undefined))).toEqual(['lead:mac-lead 0', 'mac-lane 1', 'lead:box-lead+ 0', 'side 0'])
  expect(sidebarSteps(rows(), undefined, folded).threads.map((s) => `${s.machine}/${s.thread}`)).toEqual(['local/mac-lead', 'local/mac-lane', 'box/box-lead', 'local/side'])
  // The one shown stays in sight, right under it.
  const shown = { machine: 'box', thread: 'box-lane' }
  expect(drawn(under(rows(shown)[0]!, folded, shown))).toEqual(['lead:mac-lead 0', 'mac-lane 1', 'lead:box-lead+ 0', 'box-lane 1', 'side 0'])
  expect(sidebarSteps(rows(shown), shown, folded).threads.map((s) => `${s.machine}/${s.thread}`)).toEqual(['local/mac-lead', 'local/mac-lane', 'box/box-lead', 'box/box-lane', 'local/side'])
  // The project folded too: only the one shown, a step in.
  expect(drawn(under(rows(shown)[0]!, new Set([...folded, 'site']), shown))).toEqual(['box-lane 0'])
})

it('lists pinned projects first, in the order pinned, idle or not; focused on one, only it and its pinned threads', () => {
  const sources: Source[] = [{ machine: local, projects: [
    project('site', 'Site', 3, { 'mac-daemon': 'site-lead' }), project('tuna', 'Tuna', 2, { 'mac-daemon': 'tuna-lead' }), project('app', 'App', 1), project('idle', 'Idle', 0),
  ], threads: [t('site-lead', { in: 'site' }), t('side', { in: 'site' }), t('tuna-lead', { in: 'tuna' }), t('app-thread', { in: 'app' }), t('loose')] }]
  const rows = (pins: string[] = []) => projectRows(sources, undefined, 'created', {}, pins).rows
  expect(rows().map((r) => r.id)).toEqual(['site', 'tuna', 'app', 'idle'])
  const pinned = rows(['idle', 'app'])
  expect(pinned.map((r) => [r.id, r.pinned])).toEqual([['idle', true], ['app', true], ['site', false], ['tuna', false]])
  // Alphabetical too: the pinned first, as pinned.
  expect(projectRows(sources, undefined, 'name', {}, ['tuna']).rows.map((r) => r.id)).toEqual(['tuna', 'app', 'site', 'idle'])

  // Focused on Site: its row, its pinned threads; stepping stays in it.
  const pins = pinnedRows(sources, rows(), [{ machine: 'local', thread: 'loose' }, { machine: 'local', thread: 'side' }, { machine: 'local', thread: 'tuna-lead' }])
  const focused = focusOn(rows(), pins, 'site')
  expect(focused.rows.map((r) => r.id)).toEqual(['site'])
  expect(focused.pinned.map((p) => p.thread.id)).toEqual(['side'])
  expect(sidebarSteps(focused.rows, undefined, new Set(), focused.pinned).threads.map((s) => s.thread)).toEqual(['side', 'site-lead'])
  // Not focused: everything. Focused on one not listed (yet): nothing.
  expect(focusOn(rows(), pins, null).rows).toHaveLength(4)
  expect(focusOn(rows(), pins, 'gone')).toEqual({ rows: [], pinned: [] })
})

it("nests a lead's lanes on another machine (parentAt) under it, that machine's lanes no longer its own, stepped, folded and counted as lanes", () => {
  const leads = { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }
  const far = { machine: 'mac-daemon', thread: 'mac-lead' }
  const sources = (boxLeads = leads): Source[] => [
    { machine: local, projects: [project('site', 'Site', 1, boxLeads)], threads: [
      t('mac-lead', { in: 'site', profile: lead }), t('mac-lane', { in: 'site', parent: 'mac-lead', createdAt: 2 }),
    ] },
    { machine: box, projects: [project('site', 'Site', 1, boxLeads)], threads: [
      t('box-lead', { in: 'site', profile: lead }),
      // Started there for this computer's lead; one of its own under it; and one for a thread of a machine the window doesn't know.
      t('far-lane', { in: 'site', parentAt: far, createdAt: 3, quiet: true, status: status('working') }),
      t('far-sub', { in: 'site', parent: 'far-lane', createdAt: 4 }),
      t('stranger', { in: 'site', parentAt: { machine: 'elsewhere', thread: 'mac-lead' }, createdAt: 5 }),
      // A thread of this computer's lead's id, there: workbox's lead's lane, not this computer's lead.
      t('mac-lead', { in: 'site', parent: 'box-lead', title: 'twin' }),
    ] },
  ]
  const rows = (selection?: { machine: string; thread: string }, s = sources()) => projectRows(s, selection, 'created').rows
  const [row] = rows()
  expect(row!.children.get('local/mac-lead')?.map(keyOfAt)).toEqual(['box/far-lane', 'local/mac-lane'])
  expect(row!.children.get('box/far-lane')?.map(keyOfAt)).toEqual(['box/far-sub'])
  expect(row!.lanes.map((l) => l.id)).toEqual(['mac-lane', 'far-lane', 'mac-lead'])
  // Not workbox's lead's, nor among workbox's others; a parent on a machine not known stands on its own where it is.
  expect(row!.machines[1]!.family.map(keyOfAt)).toEqual(['box/box-lead', 'box/mac-lead'])
  expect(row!.machines[0]!.family.map(keyOfAt).sort()).toEqual(['box/far-lane', 'box/far-sub', 'local/mac-lane', 'local/mac-lead'])
  expect(row!.others.map(keyOfAt)).toEqual(['box/stranger'])
  // Ids are each machine's: workbox's own "mac-lead" is under workbox's lead.
  expect(row!.children.get('box/box-lead')?.map(keyOfAt)).toEqual(['box/mac-lead'])
  expect(drawn(under(row!, new Set(), undefined))).toEqual(['lead:mac-lead 0', 'far-lane 1', 'far-sub 2', 'mac-lane 1', 'lead:box-lead 0', 'mac-lead 1', 'stranger 0'])
  // Its lanes working count for its lead, on its line and the row.
  expect(rowWord(row!)).toEqual({ tone: 'working', text: '1 lane working' })
  // Stepped through where they show; folded under the lead, out of sight but the one shown.
  const steps = (selection?: { machine: string; thread: string }, folded: ReadonlySet<string> = new Set()) =>
    sidebarSteps(rows(selection), selection, folded).threads.map((s) => `${s.machine}/${s.thread}`)
  expect(steps()).toEqual(['local/mac-lead', 'box/far-lane', 'box/far-sub', 'local/mac-lane', 'box/box-lead', 'box/mac-lead', 'box/stranger'])
  const folded = new Set(['thread:local/mac-lead'])
  expect(steps(undefined, folded)).toEqual(['local/mac-lead', 'box/box-lead', 'box/mac-lead', 'box/stranger'])
  const shown = { machine: 'box', thread: 'far-lane' }
  expect(drawn(under(rows(shown)[0]!, folded, shown))).toEqual(['lead:mac-lead+ 0', 'far-lane 1', 'lead:box-lead 0', 'mac-lead 1', 'stranger 0'])
})

it("nests every lead's lanes and theirs under it on several machines, however deep, a lane in a folder of no project or another's too", () => {
  const leads = { 'mac-daemon': 'mac-lead', 'box-daemon': 'box-lead' }
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 2, leads), project('docs', 'Docs', 1)], threads: [
      t('mac-lead', { in: 'site', profile: lead }),
      t('mac-lane', { in: 'site', parent: 'mac-lead', createdAt: 2 }),
      t('mac-sub', { in: 'site', parent: 'mac-lane', createdAt: 3 }),
      t('mac-subsub', { in: 'site', parent: 'mac-sub', createdAt: 4 }),
      // Working in a folder of no project (as a lane on the profiles' checkout), and in another project's.
      t('mac-away', { parent: 'mac-lead', createdAt: 5, cwd: '/dev/profiles', project: { root: '/dev/profiles', name: 'profiles' } }),
      t('away-sub', { parent: 'mac-away', createdAt: 6 }),
      t('mac-docs', { in: 'docs', parent: 'mac-lead', createdAt: 7 }),
      t('docs-own', { in: 'docs' }),
    ] },
    { machine: box, projects: [project('site', 'Site', 2, leads)], threads: [
      t('box-lead', { in: 'site', profile: lead }),
      t('box-lane', { in: 'site', parent: 'box-lead', createdAt: 2 }),
      t('box-sub', { in: 'site', parent: 'box-lane', createdAt: 3 }),
      t('box-away', { parent: 'box-lead', createdAt: 4 }),
    ] },
  ]
  const { rows, outside } = projectRows(sources, undefined, 'created')
  const [site, docs] = rows
  expect(several(site!)).toBe(true)
  expect(drawn(under(site!, new Set(), undefined))).toEqual([
    'lead:mac-lead 0', 'mac-docs 1', 'mac-away 1', 'away-sub 2', 'mac-lane 1', 'mac-sub 2', 'mac-subsub 3',
    'lead:box-lead 0', 'box-away 1', 'box-lane 1', 'box-sub 2',
  ])
  // Each with a fold where it started others; a lane's fold hides what's under it, not its lead's other lanes.
  expect(under(site!, new Set(), undefined).filter((l) => l.fold).map((l) => l.at.thread.id)).toEqual(['mac-lead', 'mac-away', 'mac-lane', 'mac-sub', 'box-lead', 'box-lane'])
  expect(drawn(under(site!, new Set(['thread:local/mac-lane']), undefined))).toEqual([
    'lead:mac-lead 0', 'mac-docs 1', 'mac-away 1', 'away-sub 2', 'mac-lane+ 1', 'lead:box-lead 0', 'box-away 1', 'box-lane 1', 'box-sub 2',
  ])
  // Its lead's, not Docs' nor outside any project; stepped through as shown.
  expect(docs!.threads.map(keyOfAt)).toEqual(['local/docs-own'])
  expect(outside).toEqual([])
  expect(site!.machines[0]!.family).toHaveLength(7)
  expect(sidebarSteps([site!], undefined).threads.map((s) => s.thread)).toEqual([
    'mac-lead', 'mac-docs', 'mac-away', 'away-sub', 'mac-lane', 'mac-sub', 'mac-subsub', 'box-lead', 'box-away', 'box-lane', 'box-sub',
  ])
  // Its lead archived (no longer listed): a lane in another folder stands where it is.
  const gone = projectRows([{ ...sources[0]!, threads: sources[0]!.threads!.filter((x) => x.id !== 'mac-lead') }, sources[1]!], undefined, 'created')
  expect(gone.rows.find((r) => r.id === 'docs')!.threads.map(keyOfAt).sort()).toEqual(['local/docs-own', 'local/mac-docs'])
  // The lane in a folder of no project: outside any project, on its own, what it started under it.
  expect(gone.outside.map(keyOfAt)).toEqual(['local/mac-away'])
  expect(gone.outsideUnder.get('local/mac-away')!.map(keyOfAt)).toEqual(['local/away-sub'])
})

it("keeps a project led here on one machine though its lead's lanes run on another", () => {
  const only = { 'mac-daemon': 'mac-lead' }
  const sources: Source[] = [
    { machine: local, projects: [project('site', 'Site', 1, only)], threads: [t('mac-lead', { in: 'site', profile: lead })] },
    { machine: box, projects: [project('site', 'Site', 1, only)], threads: [
      t('far-lane', { in: 'site', parentAt: { machine: 'mac-daemon', thread: 'mac-lead' }, quiet: true, status: { state: 'blocked', kind: 'question' } }),
    ] },
  ]
  const row = projectRows(sources, undefined, 'created').rows[0]!
  expect([several(row), row.running.map((m) => m.id), seatOf(row)?.id]).toEqual([false, ['local'], 'local'])
  expect(drawn(under(row, new Set(), undefined))).toEqual(['far-lane 0'])
  // Its question is the row's: needs you. Seen (shown), it isn't.
  expect(rowWord(row).text).toBe('needs you')
  expect(rowWord(row, { machine: 'box', thread: 'far-lane' }).text).toBe('')
  // workbox offline: its lane kept under the lead as last heard, not a step.
  const away = projectRows([sources[0]!, { ...sources[1]!, machine: { ...box, state: 'disconnected' } }], undefined, 'created').rows[0]!
  expect(drawn(under(away, new Set(), undefined))).toEqual(['far-lane 0'])
  expect(sidebarSteps([away], undefined).threads.map((s) => s.thread)).toEqual(['mac-lead'])
})

const keyOfAt = (at: At) => `${at.machine}/${at.thread.id}`

it("draws a project's lines as a tree: its lead's lanes under the row's lead, its other threads beside them, guides passing by", () => {
  const one: Source[] = [{ machine: local, projects: [project('site', 'Site', 1, { 'mac-daemon': 'lead' })], threads: [
    t('lead', { in: 'site' }), t('lane', { in: 'site', parent: 'lead', activeAt: 3 }), t('sub', { in: 'site', parent: 'lane' }),
    t('lane2', { in: 'site', parent: 'lead', activeAt: 2 }), t('other', { in: 'site', activeAt: 5 }), t('other2', { in: 'site', activeAt: 4 }),
  ] }]
  const row = projectRows(one, undefined, 'created').rows[0]!
  const lines = under(row, new Set(), undefined)
  expect(lines.map((l) => l.at.thread.id)).toEqual(['lane', 'sub', 'lane2', 'other', 'other2'])
  expect(treeLines(row, lines)).toEqual([
    // The lanes a level under the row's lead, the project's guide passing by them on to its other threads.
    { level: 2, more: true, through: [1] },
    { level: 3, more: false, through: [1, 2] },
    { level: 2, more: false, through: [1] },
    { level: 1, more: true, through: [] },
    { level: 1, more: false, through: [] },
  ])
  // On several machines, each machine's lead a line of the tree, its lanes under it.
  const both: Source[] = [
    { machine: local, projects: [project('app', 'App', 1, { 'box-daemon': 'box-lead' })], threads: [t('near', { in: 'app' })] },
    { machine: box, projects: [project('app', 'App', 1, { 'box-daemon': 'box-lead' })], threads: [t('box-lead', { in: 'app' }), t('box-lane', { in: 'app', parent: 'box-lead' })] },
  ]
  const split = projectRows(both, undefined, 'created').rows[0]!
  const splitLines = under(split, new Set(), undefined)
  expect(splitLines.map((l) => l.at.thread.id)).toEqual(['box-lead', 'box-lane', 'near'])
  expect(treeLines(split, splitLines).map((l) => [l.level, l.more])).toEqual([[1, true], [2, false], [1, false]])
})
