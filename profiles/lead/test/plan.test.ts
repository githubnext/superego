// Lead's plan on the board, in a real daemon and a window (./harness.ts): plans an older Lead stored, queued starts
// named in it, what the window can't know of its lanes, lanes with and without work to land, and clearing the board.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { DaemonExtension, Json, ThreadInfo, Worktree } from 'superego'
import { callTool, say, testDaemon } from 'superego/testing'
import { BOARD, LANES, PANE, type Board, type Lane } from '../shared.ts'
import { bundled, git, LEAD_MODULE, leadTest, profile, ticks } from './harness.ts'

const t = leadTest()
const { up, lanesOf, showBoard, repo } = t

it("reads a plan an older Lead stored (lanes as bare strings) and draws it; one that won't read is none, never a crash", async () => {
  // The profile as it ships, with a way to put a lead's state as an older version left it.
  const seeded = {
    ...profile({ tickMs: 100 }),
    'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
const shipped = lead({ tickMs: 100 })
export default { ...shipped, setup(superego) {
  const stored = superego.state()
  superego.method('lead.seed', async ({ id, state }) => { await stored.set(id, state); return null })
  return shipped.setup(superego)
} }
`,
  }
  t.daemon = await testDaemon({ profileName: 'lead', profile: seeded, model: [], extensions: bundled })
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  await t.daemon!.call('lead.seed', { id: lead.id, state: { plan: { title: 'Colony polish', at: 1, waves: [{ title: 'Feel', lanes: ['Ranger feel', 'Sound'] }, { lanes: [{ ref: 'Notes', kind: 'step', landed: {} }] }] } } })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => Boolean(b.plan), 'the plan on the board')
  expect(watched.value.plan!.waves.map((w) => w.lanes)).toEqual([[{ ref: 'Ranger feel' }, { ref: 'Sound' }], [{ ref: 'Notes', landed: true }]])

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await t.window!.until(() => Boolean(pane.find('[data-key="lane:Ranger feel"]') && pane.find('[data-key="lane:Sound"]')), 'its lanes drawn')
  expect(pane.text()).toContain('Colony polish')
  expect(pane.text()).not.toContain('failed to draw')

  // A plan of no shape it knows: none, the board drawn without it, said once on the console.
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await t.daemon!.call('lead.seed', { id: lead.id, state: { plan: { waves: [{ lanes: [{ title: 'no ref' }] }] } } })
  await watched.until((b) => !b.plan, 'no plan on the board')
  await t.window!.until(() => Boolean(pane.find('.lead-board__now') && !pane.find('.lead-board__row')), 'the board without it: Now alone')
  expect(warned.mock.calls.some(([m]) => String(m).includes("stored plan can't be read (wave 1 has a lane with no ref)"))).toBe(true)
  warned.mockRestore()
}, 20_000)

it('divides the plan by waves only where a wave has more than three lanes, by its title', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { title: 'Colony', waves: [{ title: 'Polish', lanes: ['Feel', 'Sound', 'Sprites', 'Menus'] }, { title: 'Ship', lanes: ['Release'] }] }),
    say('Planned.'),
  ])
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await t.window!.until(() => Boolean(pane.find('[data-key="lane:Release"]')), 'the plan drawn')
  expect([...pane.container.querySelectorAll('.lead-board__wavehead')].map((d) => d.textContent)).toEqual(['Polish'])
  // Before the wave's first lane, on main.
  expect(pane.find('.lead-board__wavehead')!.nextElementSibling!.getAttribute('data-key')).toBe('lane:Feel')
}, 20_000)

it('names queued starts in the plan, gives their lane the thread once started, drawn on its own track until then', async () => {
  await up({ tickMs: 100, cap: 1 }, [callTool('lane_start', { prompt: 'Do B', title: 'B' }), say('B queued.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  // A starts with no prompt: idle and not yet going, it holds the one slot, across a restart too.
  const a = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'A' })
  await t.daemon!.send(lead.id, 'Queue B')
  let watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.queued.length === 1, 'B queued')
  const queued = watched.value.queued[0]!.id
  expect(queued).toMatch(/^queued-/)

  await t.daemon!.restart({ model: [
    callTool('board_plan', { waves: [{ title: 'One', lanes: [a.id, queued] }, { title: 'Two', lanes: ['Sound'] }] }),
    callTool('board_ask', { question: 'B in one go?', options: ['Yes', 'No'], about: [queued] }),
    say('Planned.'), say('Ok.'), say('Ok.'),
  ] })
  watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.send(lead.id, 'Plan it')
  await watched.until((b) => Boolean(b.plan) && b.decisions.length === 1, 'the plan and the question about B')

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = (key: string) => pane.find(`[data-key="${key}"]`)
  await t.window!.until(() => Boolean(row(`lane:${queued}`) && row('lane:Sound')), 'the plan drawn')
  // Queued, with the question about it drawn on it.
  expect(row(`lane:${queued}`)!.textContent).toContain('B in one go?')
  expect(pane.text()).toContain('1 queued')
  // No wave badges: a wave of three lanes or fewer has no divider either.
  expect(pane.text()).not.toMatch(/W[12]/)
  expect(pane.find('.lead-board__wavehead')).toBeNull()

  // A archived: B starts, and its lane in the plan is its thread's.
  await t.daemon!.dispatch('thread.archive', { thread: a.id })
  await t.daemon!.waitFor(lead.id, async () => (await lanesOf(lead.id)).some((c) => c.title === 'B'), 'B started')
  const b = (await lanesOf(lead.id)).find((c) => c.title === 'B')!
  await watched.until((x) => x.plan?.waves[0]?.lanes[1]?.ref === b.id, "B's lane its thread's")
  expect(watched.value.plan!.waves.map((w) => w.lanes.map((l) => l.ref))).toEqual([[a.id, b.id], ['Sound']])
  // So is what a decision is about: still drawn on its row.
  expect(watched.value.decisions[0]!.about).toEqual([b.id])
  await t.window!.until(() => Boolean(row(`lane:${b.id}`)?.textContent?.includes('B in one go?')), "B's row its thread's, with its question")
  expect(pane.find('.lead-board__row.is-loose')).toBeNull()
}, 30_000)

it("knows what the window can't of the plan's lanes: archived threads' titles, a missing id, merged lanes, a scheduled lane's next check", async () => {
  // Schedules' list, as the board reads it: the lead's one check, a stand-in.
  let leadId = ''
  let bumpId = ''
  const schedules: DaemonExtension = {
    name: 'schedules',
    setup(superego) {
      const mine: Json[] = [{ id: 's_1', label: 'cross-spawn bump', next: 5_000, paused: false }, { id: 's_0', label: 'old', next: null, paused: false, ended: { at: 1 } }]
      // A lane's own schedule of something else (its CI check) is no scheduled lane's next check.
      superego.method('schedules.list', ({ thread }) => thread === leadId ? mine : thread === bumpId ? [{ id: 's_9', label: 'CI check', next: 7_000, paused: false }] : [])
    },
  }
  const root = repo()
  await up({ tickMs: 100 }, [say('Fixed.')], [schedules])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead', cwd: root })
  leadId = lead.id
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  // A lane done, merged and archived before the plan names it.
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Archived lanes keep their unread dot', cwd: root, options: { worktrees: true } })
  const tree = (await t.daemon!.facts(fix)).worktrees as Worktree
  writeFileSync(join(tree.path, 'a.txt'), 'one\nTWO\n')
  git(tree.path, 'commit', '-qam', 'fix')
  git(root, 'merge', '-q', '--ff-only', tree.branch)
  await t.parent.send(fix.id, 'Done?', { from: lead.id })
  await watched.until((b) => b.reports.length === 1, 'its report')
  await t.daemon!.dispatch('lead.dismiss', { id: lead.id, lane: fix.id })
  await t.daemon!.dispatch('thread.archive', { thread: fix.id })
  const bump = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Bump' })
  bumpId = bump.id

  await t.daemon!.restart({ model: [
    callTool('board_plan', { waves: [
      { lanes: [fix.id, '999999'] },
      { lanes: [
        { ref: 'cross-spawn bump', kind: 'scheduled', when: 'when the mirror has 7.1.2', after: [] },
        { ref: bump.id, kind: 'scheduled', when: 'when CI is green', after: [] },
        { ref: 'Push', kind: 'gate', after: ['Archived lanes keep their unread dot'] },
      ] },
    ] }),
    callTool('board_plan', { waves: [{ lanes: [{ ref: 'Push', after: ['Nothing'] }] }] }),
    say('Planned.'),
  ] })
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.send(lead.id, 'Plan it')
  // Its title comes with the plan, not a tick later.
  await board.until((b) => Boolean(b.plan), 'the plan')
  expect(board.value.known[fix.id]?.title).toBe('Archived lanes keep their unread dot')
  await board.until((b) => Boolean(b.known[fix.id]?.merged && b.known['cross-spawn bump']?.next), "the lanes known")
  expect(board.value.known).toEqual({
    [fix.id]: { title: 'Archived lanes keep their unread dot', thread: true, archived: true, ended: 'done', work: true, merged: true },
    999999: { missing: true },
    'cross-spawn bump': { next: 5_000, schedule: 'cross-spawn bump' },
    [bump.id]: { title: 'Bump', thread: true },
    Push: {},
  })
  // The lead hears of the id no thread here has.
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes("Thread 999999 isn't on this machine"), 'told of the missing thread')
  // A plan that names a lane it doesn't have is refused, and the last one stays.
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes('Planned.'), 'planned')
  expect(await t.daemon!.transcript(lead.id)).toContain(`waits on \\"Nothing\\", which isn't a lane of the plan`)
  expect(board.value.plan!.waves).toHaveLength(2)

  // On the board: landed by its thread's title above Now, never its id; the missing one says so, muted.
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = (key: string) => pane.find(`[data-key="${key}"]`)
  await t.window!.until(() => Boolean(row(`lane:${fix.id}`)?.querySelector('.lead-board__mark--landed')), 'the fix landed')
  expect(row(`lane:${fix.id}`)!.textContent).toContain('Archived lanes keep their unread dot')
  expect(row('lane:999999')!.querySelector('.is-missing')!.textContent).toBe('Thread 999999')
  expect(row('lane:cross-spawn bump')!.textContent).toContain('when the mirror has 7.1.2 · next check')
  expect(row('lane:Push')!.textContent).toContain('Will ask for your OK')
  expect(row('lane:Push')!.querySelector('.lead-board__chip.is-ask')).toBeNull()
}, 40_000)

it('says a scheduled lane has no next check while Schedules is off, not that it failed', async () => {
  await up({ tickMs: 100 }, [callTool('board_plan', { waves: [{ lanes: [{ ref: 'Bump', kind: 'scheduled', when: 'when the mirror has it' }] }] }), say('Planned.')])
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => Boolean(b.known.Bump?.schedulesOff), 'Schedules off')
  expect(watched.value.problems).toEqual({})
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await t.window!.until(() => pane.find('[data-key="lane:Bump"]')?.textContent?.includes('when the mirror has it · Schedules is off') ?? false, 'said on its row')
}, 20_000)

it('tells a lane with nothing to land (a review) from one to land, live and archived; an archived one is read once, not every tick', async () => {
  const root = repo()
  await up({ tickMs: 100 }, [say('echo: Review it'), say('echo: Fix it')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead', cwd: root })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const review = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Review', cwd: root, options: { worktrees: true } })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Fix', cwd: root, options: { worktrees: true } })
  const tree = (await t.daemon!.facts(fix)).worktrees as Worktree
  writeFileSync(join(tree.path, 'a.txt'), 'one\nTWO\n')
  git(tree.path, 'commit', '-qam', 'fix')
  await t.parent.send(review.id, 'Review it', { from: lead.id })
  await watched.until((b) => b.reports.length === 1, "the review's report")
  await t.parent.send(fix.id, 'Fix it', { from: lead.id })
  await watched.until((b) => b.reports.length === 2, "the fix's report")
  expect(watched.value.reports.find((r) => r.id === review.id)).toMatchObject({ work: false, merged: false })
  expect(await t.daemon!.call<Lane[]>(LANES, { id: lead.id })).toEqual(expect.arrayContaining([
    { id: review.id, answer: 'echo: Review it', work: false, merged: false },
    { id: fix.id, answer: 'echo: Fix it', work: true, merged: false },
  ]))

  // Both at rest: the review done, the fix done and not merged, the one to land; neither running.
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = (id: string) => pane.find(`[data-key="lane:${id}"]`)
  await t.window!.until(() => Boolean(row(fix.id)?.textContent?.includes('ready to land')), 'the fix to land')
  expect(row(review.id)!.textContent).toContain('done')
  expect(row(review.id)!.textContent).not.toContain('ready to land')
  expect(pane.text()).toContain('0 running · 1 to land')

  // Archived, and planned by id: the review done, the fix dropped (its work not merged), each read once.
  await t.daemon!.dispatch('lead.dismiss', { id: lead.id })
  await t.daemon!.dispatch('thread.archive', { thread: review.id })
  await t.daemon!.dispatch('thread.archive', { thread: fix.id })
  await t.window!.unmount()
  t.window = undefined
  await t.daemon!.restart({ model: [
    callTool('board_plan', { waves: [{ lanes: [review.id, fix.id] }, { lanes: [{ ref: 'Push', kind: 'gate' }] }] }),
    callTool('board_ask', { question: 'Push?', options: ['Push', 'Hold'], about: ['Push'] }),
    say('Planned.'), say('Pushing.'),
  ] })
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.send(lead.id, 'Plan it')
  await board.until((b) => b.known[fix.id]?.work !== undefined && b.known[review.id]?.work !== undefined, 'the archived lanes read')
  expect(board.value.known[review.id]).toMatchObject({ archived: true, ended: 'done', work: false, merged: false })
  expect(board.value.known[fix.id]).toMatchObject({ archived: true, ended: 'done', work: true, merged: false })
  // Merged in git behind the board's back: not read again on the next ticks (only once archived anew, said merged, or
  // ten minutes on).
  git(root, 'merge', '-q', '--ff-only', tree.branch)
  await ticks(3)
  expect(board.value.known[fix.id]?.merged).toBe(false)

  const shown = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const at = (id: string) => shown.find(`[data-key="lane:${id}"]`)
  await t.window!.until(() => Boolean(at(review.id)?.querySelector('.lead-board__mark--done')), 'the review done')
  expect(at(fix.id)!.textContent).toContain('archived, not merged')
  expect(at(fix.id)!.querySelector('.lead-board__mark--landed')).toBeNull()

  // The gate: asked, then answered on the board: decided, with the answer, in a neutral look; not passed till planned so.
  await board.until((b) => b.decisions.length === 1, 'the question about the gate')
  await t.window!.until(() => Boolean(shown.find('[data-key="lane:Push"]')?.textContent?.includes('Push?')), 'the gate asking')
  await t.daemon!.dispatch('decisions.answer', { id: board.value.decisions[0]!.id, text: 'Hold' })
  const gate = () => shown.find('[data-key="lane:Push"]')!
  await t.window!.until(() => Boolean(gate().querySelector('.lead-board__mark--decided')), 'the gate decided')
  expect(gate().textContent).toContain('You decided Hold')
  expect(gate().textContent).not.toContain('approved')
  expect(gate().querySelector('.lead-board__chip')).toBeNull()
  expect(gate().compareDocumentPosition(shown.find('.lead-board__now')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes('→ Hold'), 'the lead told')
  // (The prompt has the word in decide's description.)
  expect((await t.daemon!.transcript(lead.id)).replaceAll('the user said or approved', '').replaceAll('the approved mockup', '')).not.toContain('approved')
}, 40_000)

it('clears the board once the work is done: settled reports, answered decisions and the plan; not what runs, asks or waits', async () => {
  const second = t.hold('second')
  await up({ tickMs: 100, cap: 0 }, [
    callTool('board_plan', { title: 'Polish', summary: 'Under way.', waves: [{ title: 'One', lanes: ['A'] }] }),
    callTool('board_ask', { question: 'Still open?', options: ['Yes', 'No'] }),
    callTool('board_ask', { question: 'Answered?', options: ['Yes', 'No'] }),
    callTool('lane_start', { prompt: 'Later', title: 'Later' }),
    say('Set.'),
    say('Noted.'), say('Done here.'), say('Gone too.'), say('First pass.'), callTool('bash', { command: second.command }), say('Second pass.'),
    callTool('board_clear', {}), say('Cleared.'),
  ])
  const lead = await t.daemon!.thread('Set it up', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2 && Boolean(b.plan) && b.queued.length === 1, 'the work on the board')
  const [open, answered] = watched.value.decisions
  await t.daemon!.dispatch('decisions.answer', { id: answered!.id, text: 'Yes' })
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes('Noted.'), 'the lead told')
  await t.daemon!.idle(lead.id)

  const done = await t.parent.start({ parent: lead.id, title: 'Done', prompt: 'Do it' })
  await t.daemon!.idle(done.id)
  const gone = await t.parent.start({ parent: lead.id, title: 'Gone', prompt: 'Do it' })
  await t.daemon!.idle(gone.id)
  const busy = await t.parent.start({ parent: lead.id, title: 'Busy', prompt: 'Do it' })
  await t.daemon!.idle(busy.id)
  await watched.until((b) => b.reports.length === 3, 'all three reported')
  await t.daemon!.dispatch('thread.archive', { thread: gone.id })
  const again = t.parent.send(busy.id, 'Again', { from: lead.id })
  await t.daemon!.waitFor(lead.id, async () => (await lanesOf(lead.id)).find((c) => c.id === busy.id)?.status.state === 'working', 'Busy at work')

  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const board = () => document.querySelector<HTMLElement>('.lead-board')
  await t.window!.until(() => board()?.textContent?.includes('Polish') ?? false, 'the board')
  // Clear everything: X, or the ··· menu's, its tooltip saying what goes.
  board()!.focus()
  await t.window!.key('shift+x')
  await watched.until((b) => !b.plan && b.decisions.length === 1 && b.reports.length === 1, 'cleared')
  expect(watched.value.reports[0]!.id).toBe(busy.id)
  expect(watched.value.decisions[0]!.id).toBe(open!.id)
  expect(watched.value.queued).toHaveLength(1)
  await t.window!.until(() => !board()?.textContent?.includes('Polish'), 'the plan gone from the board')

  second.release()
  await again
  await watched.until((b) => b.reports[0]?.answer === 'Second pass.', "Busy's new report")
  await t.daemon!.send(lead.id, 'Clear the board')
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes('Cleared.'), 'the lead cleared it')
  expect(await t.daemon!.transcript(lead.id)).toContain('Cleared 1 report from the board.')
  await watched.until((b) => b.reports.length === 0, "Busy's report cleared")
  expect(watched.value.decisions.map((d) => d.id)).toEqual([open!.id])
  expect(watched.value.queued).toHaveLength(1)
}, 40_000)

it("clears what's landed off the board: those lanes off the plan with their reports and answered decisions, the rest kept, the lead told", async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { title: 'Polish', waves: [
      { lanes: [{ ref: 'Shipped', landed: { sha: 'a6d7c0f4' } }, 'Fix'] },
      { lanes: [{ ref: 'Review', after: ['Shipped', 'Fix'] }, { ref: 'Pushed', kind: 'gate', landed: true, after: [] }] },
    ] }),
    callTool('board_ask', { question: 'Tag Shipped?', options: ['Yes', 'No'], about: ['Shipped'] }),
    callTool('board_ask', { question: 'Review now?', options: ['Yes', 'No'], about: ['Review'] }),
    callTool('board_ask', { question: 'Still open?', options: ['Yes', 'No'], about: ['Shipped'] }),
    say('Planned.'), say('Noted.'), say('Noted.'), say('Leaving them out.'),
  ])
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 3 && Boolean(b.plan), 'the plan and decisions')
  const [tag, review, open] = watched.value.decisions
  await t.daemon!.dispatch('decisions.answer', { id: tag!.id, text: 'Yes' })
  await t.daemon!.dispatch('decisions.answer', { id: review!.id, text: 'Yes' })

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const button = () => [...pane.container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Hide completed')!
  await t.window!.until(() => Boolean(button()) && !button().disabled, 'history offered')
  button().click()
  await t.window!.until(() => !pane.find('[data-key="lane:Pushed"]'), 'completed hidden')
  expect(pane.find('[data-key="lane:Shipped"]')!.textContent).toContain('Still open?')
  expect(watched.value.plan!.waves.flatMap((w) => w.lanes)).toHaveLength(4)
  pane.find('button[aria-label="Show completed"]')!.click()
  await t.window!.until(() => Boolean(pane.find('[data-key="lane:Pushed"]')), 'completed restored')
  pane.find('.lead-board')!.focus()
  await t.window!.key('x')
  await watched.until((b) => b.plan?.waves.flatMap((w) => w.lanes).length === 2, 'what landed cleared')
  // Fix and Review stay, Review no longer waiting on what's gone; the passed gate and Shipped are gone, with the
  // decision answered about Shipped; the open one, and the one answered about Review, stay.
  expect(watched.value.plan!.waves).toEqual([{ lanes: [{ ref: 'Fix' }] }, { lanes: [{ ref: 'Review', after: ['Fix'] }] }])
  expect(watched.value.decisions.map((d) => d.id)).toEqual([review!.id, open!.id])
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes(`On the board, the user cleared what's landed: \\"Shipped\\", \\"Pushed\\"`), 'the lead told')
  await t.window!.until(() => !button(), 'nothing landed left')
  expect(pane.find('[data-key="lane:Shipped"]')).toBeNull()
  expect(pane.find('[data-key="lane:Fix"]')).toBeTruthy()
}, 30_000)
