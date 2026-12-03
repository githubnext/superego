// Lead in a real daemon (superego/testing's), on short timers, with the bundled worktrees, agent-ui and thread-tools:
// - the watchdog and what each lane is doing;
// - lane_start: lanes without the thread tools, never as a Lead; beyond the cap, queued and started as one finishes;
// - lane_send: one held note per working lane, delivered when it's free, or dropped on the board;
// - reports with the lane's worktree changes and merge, kept past the archive until dismissed or cleared;
// - the board: plan, waves, decisions answered by number (with undo) or in words, lanes' questions, keys and focus.
// The bundled extensions come from this repository's workspace (profiles/package.json): a copy of this folder elsewhere
// runs the profile, but not this test.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { DaemonExtension, Json, Project, ThreadInfo, Worktree } from 'superego'
import { callTool, mountUi, say, testDaemon, type TestDaemon, type TestWindow } from 'superego/testing'
// The bundled extensions Lead works with, as the app sets them up.
import worktrees from '@superego/worktrees/daemon'
import agentUi from '@superego/agent-ui/daemon'
import agentUiWindow from '@superego/agent-ui/ui'
import threadTools from '@superego/thread-tools/daemon'
import mentions from '@superego/mentions/daemon'
import board from '../board.tsx'
import type { LeadOptions } from '../lead.ts'
import { BOARD, LANES, LEAD_THREAD, PANE, SETTINGS, type Board, type Lane } from '../shared.ts'

const here = new URL('.', import.meta.url).pathname
const source = (file: string) => readFileSync(join(here, '..', file), 'utf8')

/** The profile as it ships, its daemon half on the test's timers. */
const profile = (options: LeadOptions) => ({
  'profile.ts': source('profile.ts'),
  'board.tsx': source('board.tsx'),
  'shared.ts': source('shared.ts'),
  'intent.ts': source('intent.ts'),
  'lead.ts': `import { lead } from ${JSON.stringify(join(here, '..', 'lead.ts'))}\nexport default lead(${JSON.stringify(options)})\n`,
})

let daemon: TestDaemon | undefined
let window: TestWindow | undefined
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  await window?.unmount()
  await daemon?.close()
  for (const cleanup of cleanups.splice(0)) await cleanup()
  window = daemon = undefined
})

const up = async (options: LeadOptions, model: NonNullable<Parameters<typeof testDaemon>[0]>['model'], more: NonNullable<Parameters<typeof testDaemon>[0]>['extensions'] = []) =>
  daemon = await testDaemon({ profileName: 'lead', profile: profile(options), model, extensions: [worktrees, agentUi, threadTools, ...more ?? []] })
const said = async (thread: string, text: string) => (await daemon!.transcript(thread)).split(text).length - 1
const lanesOf = async (lead: string) => (await daemon!.call<ThreadInfo[]>('thread.list', {})).filter((t) => t.parent === lead)
const showBoard = async (lead: ThreadInfo, options: { window?: boolean } = {}) => {
  window = await mountUi({ machines: [daemon!], extensions: [agentUiWindow], profile: { ref: lead.profile!, extensions: [board] }, select: { thread: lead.id }, ...options })
  return window
}

/** A git repository with a commit on main, removed after the test. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'lead-repo-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'main')
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  writeFileSync(join(root, 'a.txt'), 'one\ntwo\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'a')
  return root
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })

it('shows what a working lane is doing, and tells the lead once when it stalls', async () => {
  // The lane sits in a 3s bash call: on the board at once, stalled after 1s.
  await up({ tickMs: 100, stallMs: 1_000 }, [callTool('bash', { command: 'sleep 3' }), say('Noted.'), say('Smoke done.')])
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const smoke = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Smoke', prompt: 'Run the smoke' })
  await watched.until((b) => b.activity[smoke.id]?.subject === 'sleep 3', 'what it is doing, on the board')
  expect(watched.value.activity[smoke.id]).toMatchObject({ tool: 'bash' })
  await watched.until((b) => Boolean(b.stalled[smoke.id]), 'the stall on the board')
  expect(watched.value.stalled[smoke.id]).toMatchObject({ activity: { tool: 'bash', subject: 'sleep 3' } })
  const told = `[Smoke](thread:${smoke.id}) has made no progress for 1 min, in bash (\`sleep 3\`).`
  await daemon!.until(async () => (await said(lead.id, told)) > 0, 'the lead told')
  // Told as a notice that woke it: it answered.
  await daemon!.until(async () => (await said(lead.id, 'Noted.')) > 0, 'the lead woken')
  const once = await said(lead.id, told)

  // Done: off the stalled and activity lists, reported, and not told again.
  await daemon!.idle(smoke.id)
  await watched.until((b) => b.reports.length === 1 && !b.stalled[smoke.id] && !b.activity[smoke.id], 'its report')
  expect(watched.value.reports[0]).toMatchObject({ id: smoke.id, title: 'Smoke', outcome: 'done', answer: 'Smoke done.' })
  expect(await said(lead.id, told)).toBe(once)
}, 20_000)

it("badges what a lane is at: its tool call's command, else a task of its own while it runs", async () => {
  // Processes' live list of each thread's processes, as the board reads it: set by the test.
  let processes!: { set(scope: string, value: Json[]): void }
  const fake: DaemonExtension = { name: 'processes', setup(superego) { processes = superego.scopedValue<Json[]>('processes.list', []) } }
  await up({ tickMs: 100 }, [
    // The lane: a check behind a cd and env (the sleep holds it there; the smoke never runs), then done.
    callTool('bash', { command: 'cd . && sleep 2 || env -u ELECTRON_RUN_AS_NODE pnpm smoke 2>&1 | tail -40' }),
    say('Smoke started.'),
  ], [fake])
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Smoke', prompt: 'Run the smoke' })
  await watched.until((b) => b.activity[lane.id]?.intent === 'test', "the call's intent on the board")
  // Its command is read for that, not kept on the board.
  expect(watched.value.activity[lane.id]).not.toHaveProperty('command')

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = () => [...pane.container.querySelectorAll('.lead-board__row')].find((r) => r.textContent?.includes('Smoke'))
  const badge = () => row()?.querySelector('.lead-board__intent')
  await window!.until(() => badge()?.textContent === 'Test', 'Test on its row')
  expect(badge()!.className).toContain('lead-board__intent--test')
  // First on the row's second line, the call itself after it.
  const line = row()!.querySelector('.lead-board__l2')!
  expect(line.firstElementChild).toBe(badge())
  expect(line.querySelector('.lead-board__step')!.textContent).toBe('bash · cd . && sleep 2 || env -u ELECTRON_RUN_AS_NODE pnpm smoke 2>&1 | tail -40')

  // Done with its turn, but its build runs on as a task of its own: Build, for as long as it runs.
  await daemon!.idle(lane.id)
  await window!.until(() => !badge(), 'no badge once its call is over')
  const build = { id: 'p_1', command: 'pnpm build', name: 'build', kind: 'task', state: 'running', by: { thread: lane.id }, owner: { thread: lane.id } }
  // Not a server's (a watcher meant to stay up), nor another thread's.
  processes.set(lane.id, [
    { ...build, id: 'p_2', kind: 'server', command: 'pnpm vitest' },
    { ...build, id: 'p_3', by: { thread: lead.id } },
  ])
  await new Promise((r) => setTimeout(r, 300))
  expect(badge()).toBeFalsy()
  processes.set(lane.id, [build])
  await window!.until(() => badge()?.textContent === 'Build', 'Build while its task runs')
  expect(row()!.querySelector('.lead-board__doing')!.textContent).toBe('Buildbuild running')
  expect(badge()!.getAttribute('title')).toBe('build: pnpm build')
  processes.set(lane.id, [{ ...build, state: 'exited' }])
  await window!.until(() => !badge(), 'gone as the task ends')
}, 20_000)

it("says on the Now line what the lead itself is at: a check on main, say; not its other calls", async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['Review'] }] }),
    callTool('bash', { command: 'sleep 2 || pnpm test' }),
    say('Green.'),
  ])
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  void daemon!.send(lead.id, 'Check main')
  await watched.until((b) => b.own?.intent === 'test', "the lead's check on the board")
  const line = () => pane.find('.lead-board__now .lead-board__doing')
  await window!.until(() => line()?.textContent === 'Testbash · sleep 2 || pnpm test', 'Test on the Now line')
  await daemon!.idle(lead.id)
  await watched.until((b) => !b.own, 'gone once it is done')
  await window!.until(() => !line(), 'the Now line bare')
}, 20_000)

it('starts lanes without the thread tools, and never as a Lead: as the folder default otherwise, or the setting', async () => {
  await up({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }), say('Started.'), say('A done.'),
    callTool('lane_start', { prompt: 'Do B', title: 'B' }), say('Started.'), say('B done.'),
    callTool('lane_start', { prompt: 'Do C', title: 'C', profile: 'lead' }), say('Refused.'),
    callTool('lane_start', { prompt: 'Do D', title: 'D' }), say('Refused again.'),
  ])
  // Lead is the user's default, and there's another profile of theirs.
  mkdirSync(join(daemon!.dataDir, 'profiles', 'plain'), { recursive: true })
  writeFileSync(join(daemon!.dataDir, 'profiles', 'plain', 'profile.ts'), "export default { description: 'Plain' }\n")
  await daemon!.dispatch('settings.set', { key: 'profile.default', value: 'lead' })
  const lead = await daemon!.thread('Start A', { title: 'Lead' })
  expect(lead.profile?.name).toBe('lead')
  expect(await daemon!.transcript(lead.id)).toContain('1 of 4 lanes at work.')
  await daemon!.until(async () => (await lanesOf(lead.id)).length === 1, 'A started')
  const [a] = await lanesOf(lead.id)
  expect(a!.profile).toBeUndefined()
  expect(a!.without).toContain('thread-tools')

  await daemon!.dispatch('settings.set', { key: SETTINGS.profile, value: 'plain' })
  await daemon!.send(lead.id, 'Start B')
  await daemon!.until(async () => (await lanesOf(lead.id)).length === 2, 'B started')
  const b = (await lanesOf(lead.id)).find((t) => t.title === 'B')!
  expect(b.profile?.name).toBe('plain')
  expect(b.without).toContain('thread-tools')

  // Never as a Lead, named or picked in the setting.
  await daemon!.send(lead.id, 'Start C as a Lead')
  await daemon!.until(async () => (await said(lead.id, 'Refused.')) > 0, 'C refused')
  expect(await daemon!.transcript(lead.id)).toContain("Lanes can't run as a Lead, and lead is one")
  await daemon!.dispatch('settings.set', { key: SETTINGS.profile, value: 'lead' })
  await daemon!.send(lead.id, 'Start D')
  await daemon!.until(async () => (await said(lead.id, 'Refused again.')) > 0, 'D refused')
  expect(await daemon!.transcript(lead.id)).toContain("Lanes can't run as a Lead, and lead (Settings → Lead → Lanes run as) is one")
  expect((await lanesOf(lead.id)).map((t) => t.title).sort()).toEqual(['A', 'B'])
}, 20_000)

it('queues lane_start beyond the cap, and starts the queued as a lane finishes', async () => {
  await up({ tickMs: 100, cap: 1 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }),
    // A's first turn holds the slot while B is asked for.
    callTool('bash', { command: 'sleep 2' }),
    callTool('lane_start', { prompt: 'Do B', title: 'B' }),
    say('One started, one queued.'),
    say('A done.'),
    // B's first turn and the lead's on the queue's notice, in either order.
    say('Ok.'), say('Ok.'),
  ])
  const lead = await daemon!.thread('Start A and B', { title: 'Lead' })
  const transcript = await daemon!.transcript(lead.id)
  expect(transcript).toContain('Started [A]')
  expect(transcript).toMatch(/Queued as queued-\w+: 1 of 1 lanes at work\. It starts when one finishes, and you'll be told\./)
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.queued.map((q) => q.title).join() === 'B', 'B queued on the board')

  // A finishes and is archived: B starts, in the lead's folder, as its lane; the lead is told.
  const [a] = await lanesOf(lead.id)
  await daemon!.idle(a!.id)
  await daemon!.dispatch('thread.archive', { thread: a!.id })
  await daemon!.until(async () => (await said(lead.id, 'from the queue.')) > 0, 'the lead told of B')
  const [b] = await lanesOf(lead.id)
  expect(b).toMatchObject({ title: 'B', cwd: lead.cwd })
  expect(b!.without).toContain('thread-tools')
  expect(await daemon!.transcript(lead.id)).toContain(`Started [B](thread:${b!.id}) (id ${b!.id}) from the queue.`)
  await watched.until((x) => x.queued.length === 0, 'the queue empty')
}, 20_000)

it('holds lane_sends to a working lane as one note, and delivers it once the lane is free', async () => {
  await up({ tickMs: 100 }, [
    // The lane: in bash for 2.5s.
    callTool('bash', { command: 'sleep 2.5' }),
    // The lead: two sends while it works.
    callTool('lane_send', { thread: '10', text: 'First note' }),
    callTool('lane_send', { thread: '10', text: 'Second note' }),
    say('Sent both.'),
    // The lane: its first turn done, then the note.
    say('First pass done.'),
    say('Handled both at once.'),
  ])
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Ziplines', prompt: 'Start work' })
  expect(lane.id).toBe('10')
  await watched.until((b) => b.activity[lane.id]?.subject === 'sleep 2.5', 'the lane in bash')

  await daemon!.send(lead.id, 'Nudge twice')
  await watched.until((b) => b.held[lane.id]?.count === 2, 'two notes in one held note')
  expect(watched.value.held[lane.id]!.text).toContain('First note')
  expect(watched.value.held[lane.id]!.text).toContain('Second note')
  expect(await daemon!.transcript(lead.id)).toContain('Added to the held note (2 in it)')

  await watched.until((b) => !b.held[lane.id], 'the note delivered')
  await daemon!.until(async () => (await daemon!.transcript(lane.id)).includes('Handled both at once.'), 'the lane answered it', 10_000)
  expect(await said(lane.id, 'From [Lead]')).toBe(1)
  expect(await daemon!.transcript(lane.id)).toContain('First note')
  expect(await daemon!.transcript(lane.id)).toContain('Second note')
}, 25_000)

it('drops a held note from the board before it is delivered', async () => {
  await up({ tickMs: 100 }, [
    callTool('bash', { command: 'sleep 2.5' }),
    callTool('lane_send', { thread: '10', text: 'Stale reminder' }),
    say('Held.'),
    say('Finished clean.'),
  ])
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Ziplines', prompt: 'Start slow' })
  await watched.until((b) => Boolean(b.activity[lane.id]), 'the lane working')

  await daemon!.send(lead.id, 'Queue note')
  await watched.until((b) => b.held[lane.id]?.count === 1, 'the note held')

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await window!.until(() => pane.text().includes('1 note held'), 'the held note on the board')
  await pane.click('button[title="Drop held note (c)"]')
  await watched.until((b) => !b.held[lane.id], 'the note dropped')

  await daemon!.idle(lane.id)
  await new Promise((r) => setTimeout(r, 300))
  expect(await said(lane.id, 'Stale reminder')).toBe(0)
}, 25_000)

it("reports a lane with its worktree's changes and merge, keeps it past the archive, and drops it when dismissed", async () => {
  const root = repo()
  await up({ tickMs: 100 }, [say('Did the lane.\nAll green.')])
  const lead = await daemon!.thread(undefined, { title: 'Lead', cwd: root })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Lane', cwd: root, options: { worktrees: true } })
  const tree = (await daemon!.facts(lane)).worktrees as Worktree
  writeFileSync(join(tree.path, 'a.txt'), 'one\nTWO\nthree\n')
  writeFileSync(join(tree.path, 'b.txt'), 'b\n')
  git(tree.path, 'add', '.')
  git(tree.path, 'commit', '-qm', 'lane')

  await watched.until((b) => b.changes[lane.id]?.added === 3, 'its changes')
  expect(watched.value.changes[lane.id]).toMatchObject({ added: 3, removed: 1 })
  expect(watched.value.reports).toEqual([])

  writeFileSync(join(root, 'c.txt'), 'c\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'c')
  git(tree.path, 'rebase', '-q', 'main')
  git(root, 'merge', '-q', '--ff-only', tree.branch)
  await daemon!.send(lane.id, 'Finish it')
  await watched.until((b) => b.reports.length === 1, 'its report')
  expect(watched.value.reports[0]).toMatchObject({
    id: lane.id, title: 'Lane', outcome: 'done', answer: 'Did the lane.\nAll green.', branch: tree.branch, work: true, merged: true,
    changes: { added: 3, removed: 1, files: [{ path: 'a.txt', added: 2, removed: 1 }, { path: 'b.txt', added: 1, removed: 0 }] },
  })

  await daemon!.dispatch('thread.archive', { thread: lane.id })
  await watched.until((b) => !b.changes[lane.id], 'its changes gone with it')
  expect(watched.value.reports).toHaveLength(1)
  expect(await daemon!.call<Lane[]>(LANES, { id: lead.id })).toEqual([{ id: lane.id, answer: null, work: true, merged: true }])

  // Landed, on main above Now, with what it changed; space shows what it said.
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = () => pane.find(`[data-key="lane:${lane.id}"]`)
  await window!.until(() => row()?.textContent?.includes('landed') ?? false, 'the lane landed on the board')
  expect(row()!.textContent).toContain('Lane')
  expect(row()!.textContent).toContain('2 files')
  expect(row()!.compareDocumentPosition(pane.find('.lead-board__now')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(row()!.querySelector('.lead-board__mark--landed')).toBeTruthy()
  pane.find('.lead-board')!.focus()
  await window!.key(' ')
  await window!.until(() => pane.text().includes('Did the lane.'), 'what it said, opened')
  await pane.click('button[aria-label="Dismiss"]')
  await watched.until((b) => b.reports.length === 0, 'dismissed')
  await window!.until(() => pane.text().includes('No lanes yet.'), 'the board empty')
  await new Promise((r) => setTimeout(r, 300))
  expect(watched.value.reports).toEqual([])
}, 30_000)

it('takes a later report over an earlier one, and dismisses all at once', async () => {
  await up({ tickMs: 100 }, 'echo')
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const one = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'One', prompt: 'First from one' })
  await daemon!.idle(one.id)
  const two = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Two', prompt: 'From two' })
  await daemon!.idle(two.id)
  await watched.until((b) => b.reports.length === 2, 'both reported')
  expect(watched.value.reports.map((r) => [r.title, r.answer]).sort()).toEqual([['One', 'echo: First from one'], ['Two', 'echo: From two']])
  await daemon!.send(one.id, 'Then from one')
  await watched.until((b) => b.reports[0]?.answer === 'echo: Then from one', 'the later report')
  expect(watched.value.reports.map((r) => [r.title, r.answer])).toEqual([['One', 'echo: Then from one'], ['Two', 'echo: From two']])
  await daemon!.dispatch('lead.dismiss', { id: lead.id })
  await watched.until((b) => b.reports.length === 0, 'all dismissed')
  await new Promise((r) => setTimeout(r, 300))
  expect(watched.value.reports).toEqual([])
})

it('draws the plan as a graph, a decision on the lane it is about, answered by number (with undo) or in words', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { title: 'Colony polish', summary: 'Wave 1 is under way.', waves: [
      { title: 'Groundwork', lanes: [{ ref: 'Save format', landed: { sha: 'a6d7c0f4e5' } }, { ref: 'Tiles', landed: { sha: 'e5ac9b73' } }] },
      { title: 'Feel', lanes: ['Ranger feel', 'Sound'] },
      { lanes: [{ ref: 'Ship', kind: 'gate' }] },
    ] }),
    callTool('board_ask', { question: 'Worth a sprite?', options: ['Own sprite', { label: 'Keep the pill', description: 'as now' }], about: ['Ranger feel'] }),
    callTool('board_ask', { question: 'Ship the lookbook?', options: ['Yes', 'No'] }),
    say('On the board.'),
    say('Noted.'), say('Noted.'),
  ])
  const lead = await daemon!.thread('Plan it', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2 && Boolean(b.plan), 'the plan and decisions')
  const [sprite, ship] = watched.value.decisions

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await window!.until(() => pane.text().includes('Worth a sprite?'), 'the decision on the board')
  expect(pane.text()).toContain('Colony polish')
  expect(pane.text()).toContain('2 need you')
  // The landed wave folded into a row on main (space opens it), Now, then the plan: Ranger feel asking, with its
  // options; Sound; the gate after them, waiting on your OK.
  const keys = [...pane.container.querySelectorAll('.lead-board__metro > [data-key], .lead-board__now')].map((r) => r.getAttribute('data-key') ?? 'now')
  expect(keys).toEqual(['wave:0', 'now', 'lane:Ranger feel', 'lane:Sound', 'lane:Ship'])
  const landed = pane.find('[data-key="wave:0"]')!
  expect(landed.textContent).toContain('Groundwork · 2 landed')
  expect(landed.textContent).toContain('a6d7c0f4 e5ac9b73')
  const ranger = () => pane.find('[data-key="lane:Ranger feel"]')!
  expect(ranger().className).toContain('is-ask')
  expect(ranger().textContent).toContain('Keep the pill')
  expect(pane.find('[data-key="lane:Ship"]')!.textContent).toContain('your OK')
  expect(pane.find('[data-key="lane:Ship"]')!.textContent).toContain('waits on Ranger feel and Sound')
  // The one about no lane, above the graph; the wires drawn between them.
  expect(pane.find('.lead-board__row.is-loose')!.textContent).toContain('Ship the lookbook?')
  // The wires drawn between them (happy-dom lays nothing out: every node at one spot, so the dashed ones, with no room
  // for a dash, are left out).
  await window!.until(() => Boolean(pane.find('.lead-board__wire.is-rule') && pane.find('.lead-board__wire.is-past')), 'the wires')
  pane.find('.lead-board')!.focus()
  await window!.key('j')
  await window!.key(' ')
  await window!.until(() => landed.querySelector('.lead-board__commits')?.textContent?.includes('Tiles') ?? false, 'the wave opened')

  // n goes to the next question; 1 picks, z takes it back: nothing goes.
  await window!.key('n')
  await window!.key('1')
  expect(pane.text()).toContain('Sending “Own sprite”')
  await window!.key('z')
  expect(pane.text()).not.toContain('Sending')
  // 2 picks, and it goes once the undo's time is up: answered under its lane.
  await window!.key('2')
  await daemon!.until(async () => (await said(lead.id, `Decision ${sprite!.id}: Worth a sprite?\\n→ Keep the pill`)) > 0, 'the lead told')
  expect(await said(lead.id, '→ Own sprite')).toBe(0)
  await watched.until((b) => b.decisions[0]?.answer?.text === 'Keep the pill', 'answered on the board')
  await window!.until(() => pane.text().includes('1 needs you'), 'one left open')
  expect(ranger().className).not.toContain('is-ask')
  expect(ranger().textContent).toContain('✓ You decided Keep the pill')
  expect(pane.text()).toContain('Answered')

  // n goes to the other; r answers in words.
  await window!.key('n')
  await window!.key('r')
  await window!.type('.lead-board__reply', 'Not yet')
  await window!.key('enter')
  await daemon!.until(async () => (await said(lead.id, `Decision ${ship!.id}: Ship the lookbook?\\n→ Not yet`)) > 0, 'the words sent')

  // Nothing needs you now; Answered unfolds, x dismisses.
  await window!.until(() => !pane.find('.lead-board__needs'), 'nothing open')
  await expect(daemon!.dispatch('lead.decide', { id: lead.id, decision: sprite!.id, text: 'Own sprite' })).rejects.toThrow('already answered')
  await pane.click('[data-key="section:answered"]')
  await window!.until(() => pane.text().includes('→ Keep the pill') && pane.text().includes('→ Not yet'), 'unfolded')
  await window!.key('j')
  await window!.key('d')
  await watched.until((b) => b.decisions.length === 1, 'dismissed')
  expect(watched.value.decisions[0]!.id).toBe(ship!.id)
}, 30_000)

it('keeps the plan and decisions across a restart, and lets the lead close one', async () => {
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Migrate v2 saves?', options: ['Yes', 'No'] }), say('Asked.')])
  const lead = await daemon!.thread('Ask', { title: 'Lead' })
  let watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const { id } = watched.value.decisions[0]!
  daemon = await daemon!.restart({ model: [callTool('board_close', { id, note: 'Settled in chat: wipe' }), say('Closed.')] })
  watched = await daemon.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision after the restart')
  await daemon.send(lead.id, 'Close it')
  await watched.until((b) => b.decisions[0]?.answer?.by === 'lead', 'closed')
  expect(watched.value.decisions[0]!.answer!.text).toBe('Settled in chat: wipe')
}, 30_000)

it("answers a lane's own question on the board, and tells the lead", async () => {
  await up({ tickMs: 100 }, [callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }), say('Ok.'), say('Ok.')])
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  const save = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await window!.until(() => pane.text().includes('Keep v2 saves loadable?'), "the lane's question on the board", 10_000)
  // The row's own glyph, and the lane named without one of its own.
  const asking = () => [...pane.container.querySelectorAll('.lead-board__row.is-ask')].find((row) => row.textContent?.includes('Keep v2 saves loadable?'))
  await window!.until(() => asking()?.textContent?.includes('Save v3') ?? false, 'the lane named')
  expect(asking()!.querySelectorAll('.superego-status')).toHaveLength(1)
  pane.find('.lead-board')!.focus()
  await window!.key('2')
  await daemon!.until(async () => (await said(lead.id, '→ Wipe')) > 0, 'the lead told')
  expect(await daemon!.transcript(lead.id)).toContain(`On the board, the user answered [Save v3](thread:${save.id}): Keep v2 saves loadable?`)
  await daemon!.until(async () => (await daemon!.toolCalls(save)).some((c) => c.name === 'ask_user' && c.result?.text.includes('Wipe')), 'the lane answered')
  await window!.until(() => !pane.text().includes('Keep v2 saves loadable?'), 'the question gone')
}, 30_000)

it('takes the focus as the window goes to its pane, so keys work at once', async () => {
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Worth a sprite?', options: ['Yes', 'No'] }), say('Asked.')])
  const lead = await daemon!.thread('Ask', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  await showBoard(lead, { window: true })
  await window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await window!.until(() => document.activeElement?.classList.contains('lead-board') ?? false, 'the board focused')
  await window!.key('1')
  expect(window!.window!.text()).toContain('Sending “Yes”')
  await window!.key('z')
  // Esc goes back to the message box.
  await window!.key('escape')
  await window!.until(() => document.activeElement?.matches('.composer textarea') ?? false, 'the message box focused')
}, 20_000)

it('shows each question in its thread: where the lead asked it, the lane asking, the lane a decision is about', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Ship the lookbook?', options: ['Yes', 'No'] }),
    callTool('board_ask', { question: 'Worth a sprite?', options: ['Yes', 'No'], about: ['Save v3'] }),
    say('Asked.'),
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
    say('Ok.'), say('Ok.'), say('Ok.'),
  ])
  const lead = await daemon!.thread('Ask', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2, 'the decisions')
  const [ship] = watched.value.decisions
  const asked = (await daemon!.toolCalls(lead)).find((c) => c.name === 'board_ask')!
  expect(ship!.call).toBe(asked.id)
  const save = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })

  await showBoard(lead, { window: true })
  await window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes(text))
  const title = () => $('.thread__title')?.textContent
  await window!.until(() => Boolean(row('Keep v2 saves loadable?') && row('Worth a sprite?')), 'the questions on the board', 10_000)

  // The one about nothing: o shows where the lead asked it, in the lead's own thread, lit.
  await window!.until(() => document.activeElement?.classList.contains('lead-board') ?? false, 'the board focused')
  expect(document.querySelector('.lead-board__row.is-cursor')?.textContent).toContain('Ship the lookbook?')
  await window!.key('o')
  await window!.until(() => Boolean($('.thread__scroll .is-revealed')), "the lead's call lit")
  expect(title()).toBe('Lead')

  // The lane's own question, by its button: the lane, at its question.
  row('Keep v2 saves loadable?')!.querySelector<HTMLElement>('.lead-board__context')!.click()
  await window!.until(() => title() === 'Save v3', 'the lane shown')
  await window!.until(() => Boolean($('.thread__scroll [data-ask].is-revealed')), 'its question lit')

  // A decision about the lane (drawn above the graph, the lane asking its own): the lane.
  await window!.select({ thread: lead.id })
  await window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await window!.until(() => Boolean(row('Worth a sprite?')), 'the board again')
  expect(title()).toBe('Lead')
  row('Worth a sprite?')!.querySelector<HTMLElement>('.lead-board__context')!.click()
  await window!.until(() => title() === 'Save v3', 'the lane it is about')

  // A lane's title links as the app's do: ⌘-click, read-only in a pane beside; a click, in full.
  await window!.select({ thread: lead.id })
  await window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const link = () => [...document.querySelectorAll<HTMLElement>('.lead-board__title.is-link')].find((a) => a.textContent === 'Save v3')
  await window!.until(() => Boolean(link()), 'the lane linked')
  link()!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
  await window!.until(() => Boolean($('.thread-pane__open')), 'the lane beside, read-only')
  expect(title()).toBe('Lead')
  link()!.click()
  await window!.until(() => title() === 'Save v3', 'the lane in full')
}, 30_000)

it("reads a plan an older Lead stored (lanes as bare strings) and draws it; one that won't read is none, never a crash", async () => {
  // The profile as it ships, with a way to put a lead's state as an older version left it.
  const seeded = {
    ...profile({ tickMs: 100 }),
    'lead.ts': `import { lead } from ${JSON.stringify(join(here, '..', 'lead.ts'))}
const shipped = lead({ tickMs: 100 })
export default { ...shipped, setup(superego) {
  const stored = superego.state()
  superego.method('lead.seed', async ({ id, state }) => { await stored.set(id, state); return null })
  return shipped.setup(superego)
} }
`,
  }
  daemon = await testDaemon({ profileName: 'lead', profile: seeded, model: [], extensions: [worktrees, agentUi, threadTools] })
  const lead = await daemon.thread(undefined, { title: 'Lead' })
  await daemon.call('lead.seed', { id: lead.id, state: { plan: { title: 'Colony polish', at: 1, waves: [{ title: 'Feel', lanes: ['Ranger feel', 'Sound'] }, { lanes: [{ ref: 'Notes', kind: 'step', landed: {} }] }] } } })
  const watched = await daemon.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => Boolean(b.plan), 'the plan on the board')
  expect(watched.value.plan!.waves.map((w) => w.lanes)).toEqual([[{ ref: 'Ranger feel' }, { ref: 'Sound' }], [{ ref: 'Notes', landed: true }]])

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await window!.until(() => Boolean(pane.find('[data-key="lane:Ranger feel"]') && pane.find('[data-key="lane:Sound"]')), 'its lanes drawn')
  expect(pane.text()).toContain('Colony polish')
  expect(pane.text()).not.toContain('failed to draw')

  // A plan of no shape it knows: none, the board drawn without it, said once on the console.
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await daemon.call('lead.seed', { id: lead.id, state: { plan: { waves: [{ lanes: [{ title: 'no ref' }] }] } } })
  await watched.until((b) => !b.plan, 'no plan on the board')
  await window!.until(() => pane.text().includes('No lanes yet.'), 'the board without it')
  expect(warned.mock.calls.some(([m]) => String(m).includes("stored plan can't be read (wave 1 has a lane with no ref)"))).toBe(true)
  warned.mockRestore()
}, 20_000)

it('answers in words through Other…, and mentions a question in the message box for the lead to read', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Ship the lookbook?', options: ['Yes', 'No'] }), say('Asked.'),
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
    say('Noted.'), say('Ok.'), say('Ok.'), say('Ok.'),
  ], [mentions])
  const lead = await daemon!.thread('Ask', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const { id } = watched.value.decisions[0]!
  const save = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })

  await showBoard(lead, { window: true })
  await window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes(text))
  await window!.until(() => Boolean(row('Ship the lookbook?') && row('Keep v2 saves loadable?')), 'both questions', 10_000)
  // Other… last on each, with the next number.
  expect([...row('Ship the lookbook?')!.querySelectorAll('.lead-board__options button')].map((b) => b.textContent)).toEqual(['1Yes', '2No', '3Other…'])
  expect(row('Keep v2 saves loadable?')!.querySelector('.lead-board__other')?.textContent).toBe('3Other…')

  // Mention puts a decision in the lead's message box, which takes the keyboard; m does a lane's question.
  const box = () => $('.composer textarea') as HTMLTextAreaElement | null
  row('Ship the lookbook?')!.querySelector<HTMLElement>('.lead-board__mention')!.click()
  await window!.until(() => box()?.value.includes(`@decision:${id}`) ?? false, 'the decision mentioned')
  expect(document.activeElement).toBe(box())
  $('.lead-board')!.focus()
  await window!.key('n')
  expect($('.lead-board__row.is-cursor')?.textContent).toContain('Keep v2 saves loadable?')
  await window!.key('m')
  await window!.until(() => box()?.value.includes(`@lane-ask:${save.id}`) ?? false, "the lane's question mentioned")
  expect(box()!.value).toBe(`@decision:${id} @lane-ask:${save.id} `)
  expect(document.activeElement).toBe(box())

  // 3, the number after the options, opens a field for an answer in words; Esc lets it go.
  $('.lead-board')!.focus()
  await window!.key('n')
  expect($('.lead-board__row.is-cursor')?.textContent).toContain('Ship the lookbook?')
  await window!.key('3')
  await window!.until(() => Boolean($('.lead-board__reply')), 'the field')
  await window!.key('escape')
  await window!.until(() => !$('.lead-board__reply'), 'let go')
  // Other… clicked, then sent with ⏎: the lead hears it as the decision's answer.
  row('Ship the lookbook?')!.querySelector<HTMLElement>('.lead-board__other')!.click()
  await window!.until(() => Boolean($('.lead-board__reply')), 'the field again')
  await window!.type('.lead-board__reply', 'Next week, after the review')
  await window!.key('enter')
  await daemon!.until(async () => (await said(lead.id, `Decision ${id}: Ship the lookbook?\\n→ Next week, after the review`)) > 0, 'the lead told', 10_000)

  // Sent, the lead is told what each names: the question, its options, and how to settle it.
  await daemon!.send(lead.id, `About @decision:${id} and @lane-ask:${save.id}: let's talk`)
  await daemon!.until(async () => (await daemon!.transcript(lead.id)).includes('decision on your board'), 'the mentions read', 10_000)
  const transcript = await daemon!.transcript(lead.id)
  expect(transcript).toContain('Ship the lookbook?')
  expect(transcript).toContain('Options: 1. Yes; 2. No')
  expect(transcript).toContain(`lane's question`)
  expect(transcript).toContain('Keep v2 saves loadable?')
}, 40_000)

it('names queued starts in the plan, gives their lane the thread once started, drawn on its own track until then', async () => {
  await up({ tickMs: 100, cap: 1 }, [callTool('lane_start', { prompt: 'Do B', title: 'B' }), say('B queued.')])
  const lead = await daemon!.thread(undefined, { title: 'Lead' })
  // A starts with no prompt: idle and not yet going, it holds the one slot, across a restart too.
  const a = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'A' })
  await daemon!.send(lead.id, 'Queue B')
  let watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.queued.length === 1, 'B queued')
  const queued = watched.value.queued[0]!.id
  expect(queued).toMatch(/^queued-/)

  daemon = await daemon!.restart({ model: [
    callTool('board_plan', { waves: [{ title: 'One', lanes: [a.id, queued] }, { title: 'Two', lanes: ['Sound'] }] }),
    callTool('board_ask', { question: 'B in one go?', options: ['Yes', 'No'], about: [queued] }),
    say('Planned.'), say('Ok.'), say('Ok.'),
  ] })
  watched = await daemon.watch<Board>(BOARD, { scope: lead.id })
  await daemon.send(lead.id, 'Plan it')
  await watched.until((b) => Boolean(b.plan) && b.decisions.length === 1, 'the plan and the question about B')

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = (key: string) => pane.find(`[data-key="${key}"]`)
  await window!.until(() => Boolean(row(`lane:${queued}`) && row('lane:Sound')), 'the plan drawn')
  // Queued, with the question about it drawn on it.
  expect(row(`lane:${queued}`)!.textContent).toContain('B in one go?')
  expect(pane.text()).toContain('1 queued')
  expect(row(`lane:${queued}`)!.textContent).toContain('W1')
  expect(row('lane:Sound')!.textContent).toContain('W2')

  // A archived: B starts, and its lane in the plan is its thread's.
  await daemon.dispatch('thread.archive', { thread: a.id })
  await daemon.until(async () => (await lanesOf(lead.id)).some((c) => c.title === 'B'), 'B started')
  const b = (await lanesOf(lead.id)).find((c) => c.title === 'B')!
  await watched.until((x) => x.plan?.waves[0]?.lanes[1]?.ref === b.id, "B's lane its thread's")
  expect(watched.value.plan!.waves.map((w) => w.lanes.map((l) => l.ref))).toEqual([[a.id, b.id], ['Sound']])
  // So is what a decision is about: still drawn on its row.
  expect(watched.value.decisions[0]!.about).toEqual([b.id])
  await window!.until(() => Boolean(row(`lane:${b.id}`)?.textContent?.includes('B in one go?')), "B's row its thread's, with its question")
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
  const lead = await daemon!.thread(undefined, { title: 'Lead', cwd: root })
  leadId = lead.id
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  // A lane done, merged and archived before the plan names it.
  const fix = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Archived lanes keep their unread dot', cwd: root, options: { worktrees: true } })
  const tree = (await daemon!.facts(fix)).worktrees as Worktree
  writeFileSync(join(tree.path, 'a.txt'), 'one\nTWO\n')
  git(tree.path, 'commit', '-qam', 'fix')
  git(root, 'merge', '-q', '--ff-only', tree.branch)
  await daemon!.send(fix.id, 'Done?')
  await watched.until((b) => b.reports.length === 1, 'its report')
  await daemon!.dispatch('lead.dismiss', { id: lead.id, lane: fix.id })
  await daemon!.dispatch('thread.archive', { thread: fix.id })
  const bump = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Bump' })
  bumpId = bump.id

  daemon = await daemon!.restart({ model: [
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
  const board = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await daemon!.send(lead.id, 'Plan it')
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
  await daemon!.until(async () => (await daemon!.transcript(lead.id)).includes("Thread 999999 isn't on this machine"), 'told of the missing thread')
  // A plan that names a lane it doesn't have is refused, and the last one stays.
  await daemon!.until(async () => (await daemon!.transcript(lead.id)).includes('Planned.'), 'planned')
  expect(await daemon!.transcript(lead.id)).toContain(`waits on \\"Nothing\\", which isn't a lane of the plan`)
  expect(board.value.plan!.waves).toHaveLength(2)

  // On the board: landed by its thread's title above Now, never its id; the missing one says so, muted.
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = (key: string) => pane.find(`[data-key="${key}"]`)
  await window!.until(() => Boolean(row(`lane:${fix.id}`)?.querySelector('.lead-board__mark--landed')), 'the fix landed')
  expect(row(`lane:${fix.id}`)!.textContent).toContain('Archived lanes keep their unread dot')
  expect(row('lane:999999')!.querySelector('.is-missing')!.textContent).toBe('Thread 999999')
  expect(row('lane:cross-spawn bump')!.textContent).toContain('when the mirror has 7.1.2 · next check')
  expect(row('lane:Push')!.textContent).toContain('your OK, not asked yet')
  expect(row('lane:Push')!.querySelector('.lead-board__chip.is-ask')).toBeNull()
}, 40_000)

it('says a scheduled lane has no next check while Schedules is off, not that it failed', async () => {
  await up({ tickMs: 100 }, [callTool('board_plan', { waves: [{ lanes: [{ ref: 'Bump', kind: 'scheduled', when: 'when the mirror has it' }] }] }), say('Planned.')])
  const lead = await daemon!.thread('Plan it', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => Boolean(b.known.Bump?.schedulesOff), 'Schedules off')
  expect(watched.value.problems).toEqual({})
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await window!.until(() => pane.find('[data-key="lane:Bump"]')?.textContent?.includes('when the mirror has it · Schedules is off') ?? false, 'said on its row')
}, 20_000)

it('tells a lane with nothing to land (a review) from one to land, live and archived; an archived one is read once, not every tick', async () => {
  const root = repo()
  await up({ tickMs: 100 }, 'echo')
  const lead = await daemon!.thread(undefined, { title: 'Lead', cwd: root })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  const review = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Review', cwd: root, options: { worktrees: true } })
  const fix = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Fix', cwd: root, options: { worktrees: true } })
  const tree = (await daemon!.facts(fix)).worktrees as Worktree
  writeFileSync(join(tree.path, 'a.txt'), 'one\nTWO\n')
  git(tree.path, 'commit', '-qam', 'fix')
  await daemon!.send(review.id, 'Review it')
  await watched.until((b) => b.reports.length === 1, "the review's report")
  await daemon!.send(fix.id, 'Fix it')
  await watched.until((b) => b.reports.length === 2, "the fix's report")
  expect(watched.value.reports.find((r) => r.id === review.id)).toMatchObject({ work: false, merged: false })
  expect(await daemon!.call<Lane[]>(LANES, { id: lead.id })).toEqual(expect.arrayContaining([
    { id: review.id, answer: 'echo: Review it', work: false, merged: false },
    { id: fix.id, answer: 'echo: Fix it', work: true, merged: false },
  ]))

  // Both at rest: the review done, the fix done and not merged, the one to land; neither running.
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = (id: string) => pane.find(`[data-key="lane:${id}"]`)
  await window!.until(() => Boolean(row(fix.id)?.textContent?.includes('done, not merged')), 'the fix to land')
  expect(row(review.id)!.textContent).toContain('done')
  expect(row(review.id)!.textContent).not.toContain('not merged')
  expect(pane.text()).toContain('0 running · 1 to land')

  // Archived, and planned by id: the review done, the fix dropped (its work not merged), each read once.
  await daemon!.dispatch('lead.dismiss', { id: lead.id })
  await daemon!.dispatch('thread.archive', { thread: review.id })
  await daemon!.dispatch('thread.archive', { thread: fix.id })
  await window!.unmount()
  window = undefined
  daemon = await daemon!.restart({ model: [
    callTool('board_plan', { waves: [{ lanes: [review.id, fix.id] }, { lanes: [{ ref: 'Push', kind: 'gate' }] }] }),
    callTool('board_ask', { question: 'Push?', options: ['Push', 'Hold'], about: ['Push'] }),
    say('Planned.'), say('Pushing.'),
  ] })
  const board = await daemon.watch<Board>(BOARD, { scope: lead.id })
  await daemon.send(lead.id, 'Plan it')
  await board.until((b) => b.known[fix.id]?.work !== undefined && b.known[review.id]?.work !== undefined, 'the archived lanes read')
  expect(board.value.known[review.id]).toMatchObject({ archived: true, ended: 'done', work: false, merged: false })
  expect(board.value.known[fix.id]).toMatchObject({ archived: true, ended: 'done', work: true, merged: false })
  // Merged in git behind the board's back: not read again on the next ticks (only once archived anew, said merged, or
  // ten minutes on).
  git(root, 'merge', '-q', '--ff-only', tree.branch)
  await new Promise((r) => setTimeout(r, 600))
  expect(board.value.known[fix.id]?.merged).toBe(false)

  const shown = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const at = (id: string) => shown.find(`[data-key="lane:${id}"]`)
  await window!.until(() => Boolean(at(review.id)?.querySelector('.lead-board__mark--done')), 'the review done')
  expect(at(fix.id)!.textContent).toContain('archived, not merged')
  expect(at(fix.id)!.querySelector('.lead-board__mark--landed')).toBeNull()

  // The gate: asked, then answered on the board: decided, with the answer, in a neutral look; not passed till planned so.
  await board.until((b) => b.decisions.length === 1, 'the question about the gate')
  await window!.until(() => Boolean(shown.find('[data-key="lane:Push"]')?.textContent?.includes('Push?')), 'the gate asking')
  await daemon.dispatch('lead.decide', { id: lead.id, decision: board.value.decisions[0]!.id, text: 'Hold' })
  const gate = () => shown.find('[data-key="lane:Push"]')!
  await window!.until(() => Boolean(gate().querySelector('.lead-board__mark--decided')), 'the gate decided')
  expect(gate().textContent).toContain('You decided Hold')
  expect(gate().textContent).not.toContain('approved')
  expect(gate().querySelector('.lead-board__chip')).toBeNull()
  expect(gate().compareDocumentPosition(shown.find('.lead-board__now')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  await daemon.until(async () => (await daemon!.transcript(lead.id)).includes('→ Hold'), 'the lead told')
  expect(await daemon.transcript(lead.id)).not.toContain('approved')
}, 40_000)

it('clears the board once the work is done: settled reports, answered decisions and the plan; not what runs, asks or waits', async () => {
  await up({ tickMs: 100, cap: 0 }, [
    callTool('board_plan', { title: 'Polish', summary: 'Under way.', waves: [{ title: 'One', lanes: ['A'] }] }),
    callTool('board_ask', { question: 'Still open?', options: ['Yes', 'No'] }),
    callTool('board_ask', { question: 'Answered?', options: ['Yes', 'No'] }),
    callTool('lane_start', { prompt: 'Later', title: 'Later' }),
    say('Set.'),
    say('Noted.'), say('Done here.'), say('Gone too.'), say('First pass.'), callTool('bash', { command: 'sleep 4' }), say('Second pass.'),
    callTool('board_clear', {}), say('Cleared.'),
  ])
  const lead = await daemon!.thread('Set it up', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2 && Boolean(b.plan) && b.queued.length === 1, 'the work on the board')
  const [open, answered] = watched.value.decisions
  await daemon!.dispatch('lead.decide', { id: lead.id, decision: answered!.id, text: 'Yes' })
  await daemon!.until(async () => (await daemon!.transcript(lead.id)).includes('Noted.'), 'the lead told')
  await daemon!.idle(lead.id)

  const done = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Done', prompt: 'Do it' })
  await daemon!.idle(done.id)
  const gone = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Gone', prompt: 'Do it' })
  await daemon!.idle(gone.id)
  const busy = await daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Busy', prompt: 'Do it' })
  await daemon!.idle(busy.id)
  await watched.until((b) => b.reports.length === 3, 'all three reported')
  await daemon!.dispatch('thread.archive', { thread: gone.id })
  const again = daemon!.send(busy.id, 'Again')
  await daemon!.until(async () => (await lanesOf(lead.id)).find((c) => c.id === busy.id)?.status.state === 'working', 'Busy at work')

  await showBoard(lead, { window: true })
  await window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const board = () => document.querySelector<HTMLElement>('.lead-board')
  await window!.until(() => board()?.textContent?.includes('Polish') ?? false, 'the board')
  // Clear everything: X, or the ··· menu's, its tooltip saying what goes.
  board()!.focus()
  await window!.key('shift+x')
  await watched.until((b) => !b.plan && b.decisions.length === 1 && b.reports.length === 1, 'cleared')
  expect(watched.value.reports[0]!.id).toBe(busy.id)
  expect(watched.value.decisions[0]!.id).toBe(open!.id)
  expect(watched.value.queued).toHaveLength(1)
  await window!.until(() => !board()?.textContent?.includes('Polish'), 'the plan gone from the board')

  await again
  await watched.until((b) => b.reports[0]?.answer === 'Second pass.', "Busy's new report")
  await daemon!.send(lead.id, 'Clear the board')
  await daemon!.until(async () => (await daemon!.transcript(lead.id)).includes('Cleared.'), 'the lead cleared it')
  expect(await daemon!.transcript(lead.id)).toContain('Cleared 1 report from the board.')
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
  const lead = await daemon!.thread('Plan it', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 3 && Boolean(b.plan), 'the plan and decisions')
  const [tag, review, open] = watched.value.decisions
  await daemon!.dispatch('lead.decide', { id: lead.id, decision: tag!.id, text: 'Yes' })
  await daemon!.dispatch('lead.decide', { id: lead.id, decision: review!.id, text: 'Yes' })

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const button = () => [...pane.container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Clear landed')!
  await window!.until(() => Boolean(button()) && !button().disabled, 'Clear landed offered')
  pane.find('.lead-board')!.focus()
  await window!.key('x')
  await watched.until((b) => b.plan?.waves.flatMap((w) => w.lanes).length === 2, 'what landed cleared')
  // Fix and Review stay, Review no longer waiting on what's gone; the passed gate and Shipped are gone, with the
  // decision answered about Shipped; the open one, and the one answered about Review, stay.
  expect(watched.value.plan!.waves).toEqual([{ lanes: [{ ref: 'Fix' }] }, { lanes: [{ ref: 'Review', after: ['Fix'] }] }])
  expect(watched.value.decisions.map((d) => d.id)).toEqual([review!.id, open!.id])
  await daemon!.until(async () => (await daemon!.transcript(lead.id)).includes(`On the board, the user cleared what's landed: \\"Shipped\\", \\"Pushed\\"`), 'the lead told')
  await window!.until(() => button().disabled, 'nothing landed left')
  expect(pane.find('[data-key="lane:Shipped"]')).toBeNull()
  expect(pane.find('[data-key="lane:Fix"]')).toBeTruthy()
}, 30_000)

it("reaches only its own leads' boards, and answers decisions for the user only from the window", async () => {
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Worth a sprite?', options: ['Yes', 'No'] }), say('Asked.')])
  const lead = await daemon!.thread('Ask', { title: 'Lead' })
  const watched = await daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const other = await daemon!.call<ThreadInfo>('thread.start', { noProfile: true, title: 'Other' })
  await expect(daemon!.call(LANES, { id: other.id })).rejects.toMatchObject({ kind: 'not_found' })
  for (const [action, params] of [['lead.dismiss', {}], ['lead.clear', {}], ['lead.clearLanded', { lanes: [{ title: 'x' }] }], ['lead.dropNote', { lane: 'x' }], ['lead.relay', { lane: 'x', question: 'q', text: 'a' }]] as const) {
    await expect(daemon!.dispatch(action, { id: other.id, ...params })).rejects.toMatchObject({ kind: 'not_found' })
  }
  const decision = watched.value.decisions[0]!.id
  await expect(daemon!.dispatch('lead.decide', { id: other.id, decision, text: 'Yes' })).rejects.toMatchObject({ kind: 'not_found' })
  // Not from a thread's shell: the command line can't run it.
  const actions = await daemon!.call<{ id: string; expose?: string[] }[]>('action.list', {})
  expect(actions.find((a) => a.id === 'lead.decide')?.expose).toEqual(['ui'])
  await daemon!.dispatch('lead.decide', { id: lead.id, decision, text: 'Yes' })
  await watched.until((b) => b.decisions[0]?.answer?.text === 'Yes', 'answered')
}, 20_000)

/** This daemon's machine id, as projects name machines. */
const machineOf = () => readFileSync(join(daemon!.dataDir, 'machine-id'), 'utf8').trim()
const projectOf = (id: string) => daemon!.call<Project>('project.get', { id })

it("is remembered as its machine's lead of the project as it starts there, and as it's used where this machine names none", async () => {
  await up({ tickMs: 60_000 }, [say('Here.'), say('Also here.')])
  const dir = mkdtempSync(join(tmpdir(), 'lead-project-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const project = await daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  const me = machineOf()
  const named = async () => (await projectOf(project.id)).machineSettings?.[me]?.[LEAD_THREAD]
  const first = await daemon!.thread(undefined, { cwd: dir, title: 'First' })
  await daemon!.until(async () => (await named()) === first.id, 'the first lead remembered')
  // This machine's own: nothing shared.
  expect((await projectOf(project.id)).settings[LEAD_THREAD]).toBeUndefined()
  const second = await daemon!.thread(undefined, { cwd: dir, title: 'Second' })
  await daemon!.until(async () => (await named()) === second.id, 'a newer lead remembered as it starts')
  // A lane of it isn't the lead; nor is a thread outside any project.
  await daemon!.call('thread.start', { parent: second.id, title: 'Lane', noProfile: true })
  expect(await named()).toBe(second.id)
  // Each machine's own: not set as a shared setting.
  await expect(daemon!.dispatch('project.update', { id: project.id, settings: { [LEAD_THREAD]: first.id } })).rejects.toMatchObject({ kind: 'invalid' })
  // Forgotten, the first one used is it again; while one is named and there, using another doesn't take it.
  await daemon!.dispatch('project.update', { id: project.id, here: { [LEAD_THREAD]: null } })
  await daemon!.send(first, 'Still there?')
  await daemon!.until(async () => (await named()) === first.id, 'the one used remembered')
  await daemon!.send(second, 'And you?')
  expect(await named()).toBe(first.id)
}, 20_000)

it("never takes another machine's lead, and leaves what's there of a shared lead from before leads were each machine's", async () => {
  await up({ tickMs: 60_000 }, [say('Here.'), say('Also here.')])
  const dir = mkdtempSync(join(tmpdir(), 'lead-project-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const site = await daemon!.dispatch<Project>('project.create', { path: dir, name: 'Site' })
  const other = mkdtempSync(join(tmpdir(), 'lead-project-'))
  cleanups.push(() => rmSync(other, { recursive: true, force: true }))
  const elsewhere = await daemon!.dispatch<Project>('project.create', { path: other, name: 'Elsewhere' })
  const lead = await daemon!.thread(undefined, { cwd: dir, title: 'Lead' })
  const me = machineOf()
  await daemon!.until(async () => (await projectOf(site.id)).machineSettings?.[me]?.[LEAD_THREAD] === lead.id, 'remembered')
  // Workbox has its own lead of Site, and names it; Elsewhere's shared lead is workbox's too, and Site's another.
  await daemon!.restart({
    whileStopped: () => rewrite(daemon!, (p) => {
      if (p.id === site.id) { p.settings = { [LEAD_THREAD]: 'box-old' }; p.machineSettings = { box: { settings: { [LEAD_THREAD]: 'box-lead' }, updatedAt: 1 } } }
      if (p.id === elsewhere.id) { p.settings = { [LEAD_THREAD]: 'box-lead-2' }; p.machineSettings = { box: { settings: { [LEAD_THREAD]: 'box-lead-2' }, updatedAt: 1 } } }
    }),
  })
  // Site's shared lead named no machine's: gone; this machine's own kept. Elsewhere's is workbox's, for workbox to take.
  await daemon!.until(async () => (await projectOf(site.id)).settings[LEAD_THREAD] === undefined, 'the stray shared lead cleared')
  expect(await projectOf(site.id)).toMatchObject({ machineSettings: { [me]: { [LEAD_THREAD]: lead.id }, box: { [LEAD_THREAD]: 'box-lead' } } })
  expect((await projectOf(elsewhere.id)).settings[LEAD_THREAD]).toBe('box-lead-2')
  // A new lead here takes this machine's, and leaves workbox's.
  const next = await daemon!.thread(undefined, { cwd: dir, title: 'Next' })
  await daemon!.until(async () => (await projectOf(site.id)).machineSettings?.[me]?.[LEAD_THREAD] === next.id, 'the new one remembered')
  expect((await projectOf(site.id)).machineSettings?.box).toEqual({ [LEAD_THREAD]: 'box-lead' })
}, 30_000)

it("keeps each machine's last used lead from before leads were each machine's, not only the one the project's shared lead named", async () => {
  // Two machines with a folder of Site each, and Lead threads there; the project's shared lead named the Mac's.
  await up({ tickMs: 60_000 }, [say('Mac.'), say('Mac again.'), say('Mac later.')])
  const box = await testDaemon({ profileName: 'lead', profile: profile({ tickMs: 60_000 }), model: [say('Box.'), say('Box again.'), say('Box later.')], extensions: [worktrees, agentUi, threadTools] })
  cleanups.push(() => box.close())
  const mac = daemon!
  const dirOf = () => {
    const dir = mkdtempSync(join(tmpdir(), 'lead-project-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    return dir
  }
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
