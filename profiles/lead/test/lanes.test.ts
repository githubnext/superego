// Lead's lanes, in a real daemon (./harness.ts):
// - the watchdog and what each lane (and the lead itself) is doing;
// - lane_start: lanes with the thread tools, never as a Lead; beyond the cap, queued and started as one finishes;
// - lane_send: a steer into a working lane, after its current step; held while paused, or dropped on the board;
// - reports with the lane's worktree changes and merge, kept past the archive until dismissed or cleared.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { DaemonExtension, Json, Project, ThreadInfo, Worktree } from 'superego'
import { callTool, callTools, say, testDaemon, type Turn } from 'superego/testing'
import { BOARD, LANES, LANES_PROFILE, PANE, type Board, type Lane } from '../shared.ts'
import { bundled, editable, git, interrupted, leadTest, ticks } from './harness.ts'

const t = leadTest()
const { up, said, lanesOf, showBoard, repo } = t

it('shows what a working lane is doing, and tells the lead once when it stalls', async () => {
  // The lane sits in a bash call until let go: on the board at once, stalled after 300ms.
  const smokeRun = t.hold('smoke')
  await up({ tickMs: 100, stallMs: 300 }, [callTool('bash', { command: smokeRun.command }), say('Noted.'), say('Smoke done.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const smoke = await t.parent.start({ parent: lead.id, title: 'Smoke', prompt: 'Run the smoke' })
  await watched.until((b) => b.activity[smoke.id]?.subject === smokeRun.command, 'what it is doing, on the board')
  expect(watched.value.activity[smoke.id]).toMatchObject({ tool: 'bash' })
  await watched.until((b) => Boolean(b.stalled[smoke.id]), 'the stall on the board')
  expect(watched.value.stalled[smoke.id]).toMatchObject({ activity: { tool: 'bash', subject: smokeRun.command } })
  const told = `[Smoke](thread:${smoke.id}) has been in bash (\`${smokeRun.command}\`) for 1 min, with no other progress.`
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, told)) > 0, 'the lead told')
  // Told as a notice that woke it: it answered.
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted.')) > 0, 'the lead woken')
  const once = await said(lead.id, told)
  // Still stalled for a few ticks more (its turn's end one of them), not told again.
  await t.daemon!.idle(lead.id)
  await ticks(3)
  expect(watched.value.stalled[smoke.id]).toBeTruthy()

  // Done: off the stalled and activity lists, reported, and not told again.
  smokeRun.release()
  await t.daemon!.idle(smoke.id)
  await watched.until((b) => b.reports.length === 1 && !b.stalled[smoke.id] && !b.activity[smoke.id], 'its report')
  expect(watched.value.reports[0]).toMatchObject({ id: smoke.id, title: 'Smoke', outcome: 'done', answer: 'Smoke done.' })
  expect(await said(lead.id, told)).toBe(once)
}, 20_000)

it("badges what a lane is at: its tool call's command, else a task of its own while it runs", async () => {
  // Processes' live list of each thread's processes, as the board reads it: set by the test.
  let processes!: { set(scope: string, value: Json[]): void }
  const fake: DaemonExtension = { name: 'processes', setup(superego) { processes = superego.scopedValue<Json[]>('processes.list', []) } }
  // The lane: a check behind a cd and env (the hold keeps it there until let go; the smoke never runs), then done.
  const checking = t.hold('check')
  const check = `cd . && ${checking.command} || env -u ELECTRON_RUN_AS_NODE pnpm smoke 2>&1 | tail -40`
  await up({ tickMs: 100 }, [
    callTool('bash', { command: check }),
    say('Smoke started.'),
  ], [fake])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.parent.start({ parent: lead.id, title: 'Smoke', prompt: 'Run the smoke' })
  await watched.until((b) => b.activity[lane.id]?.intent === 'test', "the call's intent on the board")
  // Its command is read for that, not kept on the board.
  expect(watched.value.activity[lane.id]).not.toHaveProperty('command')

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = () => [...pane.container.querySelectorAll('.lead-board__row')].find((r) => r.textContent?.includes('Smoke'))
  const badge = () => row()?.querySelector('.lead-board__intent')
  await t.window!.until(() => badge()?.textContent === 'Test', 'Test on its row')
  expect(badge()!.className).toContain('lead-board__intent--test')
  // First on the row's second line, the call itself after it.
  const line = row()!.querySelector('.lead-board__l2')!
  expect(line.firstElementChild).toBe(badge())
  // The call as the board shows it, cut to its width: on a Mac the pipe's folder alone is 70 characters and more.
  const shown = line.querySelector('.lead-board__step')!.textContent!
  expect(`bash · ${check}`.startsWith(shown.replace(/…$/, ''))).toBe(true)
  expect(shown).toMatch(/^bash · cd \. && head -n 1 /)

  // Done with its turn, but its build runs on as a task of its own: Build, for as long as it runs.
  checking.release()
  await t.daemon!.idle(lane.id)
  await t.window!.until(() => !badge(), 'no badge once its call is over')
  const build = { id: 'p_1', command: 'pnpm build', name: 'build', kind: 'task', state: 'running', by: { thread: lane.id }, owner: { thread: lane.id } }
  // Not a server's (a watcher meant to stay up), nor another thread's: each a test, which would outweigh the build.
  processes.set(lane.id, [
    { ...build, id: 'p_2', kind: 'server', command: 'pnpm vitest' },
    { ...build, id: 'p_3', command: 'pnpm test', by: { thread: lead.id } },
    build,
  ])
  await t.window!.until(() => Boolean(badge()), 'a badge while its task runs')
  expect(badge()!.textContent).toBe('Build')
  expect(row()!.querySelector('.lead-board__doing')!.textContent).toBe('Buildbuild running')
  expect(badge()!.getAttribute('title')).toBe('build: pnpm build')
  processes.set(lane.id, [{ ...build, state: 'exited' }])
  await t.window!.until(() => !badge(), 'gone as the task ends')
}, 20_000)

it("says on the Now line what the lead itself is at: a check on main, say; not its other calls", async () => {
  const checking = t.hold('check')
  const check = `${checking.command} || pnpm test`
  await up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: ['Review'] }] }),
    callTool('bash', { command: check }),
    say('Green.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  // Its run, waited out below: a wait left running would outlive the daemon.
  const run = t.daemon!.send(lead.id, 'Check main')
  await watched.until((b) => b.own?.intent === 'test', "the lead's check on the board")
  const line = () => pane.find('.lead-board__now .lead-board__doing')
  const nowMark = () => pane.find('.lead-board__now .lead-board__mark--now')
  await t.window!.until(() => line()?.textContent === `Testbash · ${check}`, 'Test on the Now line')
  expect(nowMark()?.classList.contains('superego-status--working')).toBe(true)
  checking.release()
  await run
  await watched.until((b) => !b.own, 'gone once it is done')
  await t.window!.until(() => !line(), 'the Now line bare')
  await t.window!.until(() => Boolean(nowMark()?.classList.contains('superego-status--done')), 'Now mark stops spinning when idle')
}, 20_000)

it('gives the lead itself the thread tools', async () => {
  await up({}, [callTool('thread_list', {}), say('Listed.')])
  const lead = await t.daemon!.thread('List the threads', { title: 'Lead' })
  expect(lead.profile?.name).toBe('lead')
  expect(lead.without ?? []).not.toContain('thread-tools')
  const [call] = await t.daemon!.toolCalls(lead.id)
  expect(call).toMatchObject({ name: 'thread_list', result: { isError: false } })
})

it("starts lanes with the thread tools, and never as a Lead: as the folder default otherwise, or its project's setting", async () => {
  await up({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }), say('Started.'), say('A done.'),
    callTool('lane_start', { prompt: 'Do B', title: 'B' }), say('Started.'), say('B done.'),
    callTool('lane_start', { prompt: 'Do C', title: 'C', profile: 'lead' }), say('Refused.'),
    callTool('lane_start', { prompt: 'Do D', title: 'D' }), say('Refused again.'),
  ])
  // Lead is the user's default, and there's another profile of theirs.
  mkdirSync(join(t.daemon!.dataDir, 'profiles', 'plain'), { recursive: true })
  writeFileSync(join(t.daemon!.dataDir, 'profiles', 'plain', 'profile.ts'), "export default { description: 'Plain' }\n")
  await t.daemon!.dispatch('settings.set', { key: 'profile.default', value: 'lead' })
  const cwd = t.dir('lead-project-')
  const project = await t.daemon!.dispatch<Project>('project.create', { path: cwd, name: 'Site' })
  const lead = await t.daemon!.thread('Start A', { cwd, title: 'Lead' })
  expect(lead.profile?.name).toBe('lead')
  expect(await t.daemon!.transcript(lead.id)).toContain('1 of 4 lanes at work.')
  await t.daemon!.waitFor(lead.id, async () => (await lanesOf(lead.id)).length === 1, 'A started')
  const [a] = await lanesOf(lead.id)
  expect(a!.profile).toBeUndefined()
  expect(a!.without ?? []).not.toContain('thread-tools')

  await t.daemon!.dispatch('project.update', { id: project.id, here: { [LANES_PROFILE]: 'plain' } })
  await t.daemon!.send(lead.id, 'Start B')
  await t.daemon!.waitFor(lead.id, async () => (await lanesOf(lead.id)).length === 2, 'B started')
  const b = (await lanesOf(lead.id)).find((t) => t.title === 'B')!
  expect(b.profile?.name).toBe('plain')
  expect(b.without ?? []).not.toContain('thread-tools')

  // Never as a Lead, named or picked in the setting.
  await t.daemon!.send(lead.id, 'Start C as a Lead')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Refused.')) > 0, 'C refused')
  expect(await t.daemon!.transcript(lead.id)).toContain("Lanes can't run as a Lead, and lead is one")
  await t.daemon!.dispatch('project.update', { id: project.id, here: { [LANES_PROFILE]: 'lead' } })
  await t.daemon!.send(lead.id, 'Start D')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Refused again.')) > 0, 'D refused')
  expect(await t.daemon!.transcript(lead.id)).toContain("Lanes can't run as a Lead, and lead (Project settings → Lanes run as) is one")
  expect((await lanesOf(lead.id)).map((t) => t.title).sort()).toEqual(['A', 'B'])
}, 20_000)

it('queues lane_start beyond the cap, and starts the queued as a lane finishes', async () => {
  const busy = t.hold('a')
  await up({ tickMs: 100, cap: 1 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }),
    // A's first turn holds the slot while B is asked for.
    callTool('bash', { command: busy.command }),
    callTool('lane_start', { prompt: 'Do B', title: 'B' }),
    say('One started, one queued.'),
    say('A done.'),
    // B's first turn and the lead's on the queue's notice, in either order.
    say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Start A and B', { title: 'Lead' })
  const transcript = await t.daemon!.transcript(lead.id)
  expect(transcript).toContain('Started [A]')
  expect(transcript).toMatch(/Queued as queued-\w+: 1 of 1 lanes at work\. It starts when one finishes, and you'll be told\./)
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.queued.map((q) => q.title).join() === 'B', 'B queued on the board')

  // A finishes and is archived: B starts, in the lead's folder, as its lane; the lead is told.
  const [a] = await lanesOf(lead.id)
  busy.release()
  await t.daemon!.idle(a!.id)
  await t.daemon!.dispatch('thread.archive', { thread: a!.id })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'from the queue.')) > 0, 'the lead told of B')
  const [b] = await lanesOf(lead.id)
  expect(b).toMatchObject({ title: 'B', cwd: lead.cwd })
  expect(b!.without ?? []).not.toContain('thread-tools')
  expect(await t.daemon!.transcript(lead.id)).toContain(`Started [B](thread:${b!.id}) (id ${b!.id}) from the queue.`)
  await watched.until((x) => x.queued.length === 0, 'the queue empty')
}, 20_000)

it('cancels a queued start by its id: off the queue and the plan, its question kept, and the next one starts in its place', async () => {
  await up({ tickMs: 100, cap: 1 }, [
    callTool('lane_start', { prompt: 'Do B', title: 'B' }), callTool('lane_start', { prompt: 'Do C', title: 'C' }), say('Queued.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  // Not yet going, A holds the one slot, across a restart too.
  const a = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'A' })
  await t.daemon!.send(lead.id, 'Queue B and C')
  let watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.queued.length === 2, 'both queued')
  const [b, c] = watched.value.queued.map((q) => q.id)
  await t.daemon!.restart({ model: [
    callTool('board_plan', { waves: [{ lanes: [a.id] }, { lanes: [b!] }, { lanes: [c!] }] }),
    callTool('board_ask', { question: 'B in one go?', options: ['Yes', 'No'], about: [b!] }),
    callTool('lane_archive', { thread: b! }),
    callTool('lane_archive', { thread: b! }),
    say('Cancelled.'), say('C done.'), say('Noted.'),
  ] })
  await t.daemon!.send(lead.id, 'Drop B')
  const replies = (await t.daemon!.toolCalls(lead.id)).filter((x) => x.name === 'lane_archive').map((x) => x.result)
  expect(replies[0]!.text).toBe(`Cancelled "B" (${b}) before it started. Your question about it is still on the board: board_close it if it no longer matters.`)
  expect(replies[1]!.text).toContain(`${b} isn't queued: it started, or was cancelled.`)

  watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((x) => x.queued.length === 1 && x.asks.length === 1, 'B off the board')
  expect(watched.value.queued.map((q) => q.id)).toEqual([c])
  // Its wave went with it.
  expect(watched.value.plan!.waves.map((w) => w.lanes.map((l) => l.ref))).toEqual([[a.id], [c]])
  expect(watched.value.asks[0]).toMatchObject({ question: 'B in one go?', about: ['B'] })
  const w = await showBoard(lead, { window: true })
  // The run of steps it's folded in, opened.
  await w.until(() => Boolean(document.querySelector('.thread__scroll details.steps--run > summary')), 'the steps')
  for (const run of document.querySelectorAll<HTMLElement>('.thread__scroll details.steps--run > summary')) run.click()
  await w.until(() => [...document.querySelectorAll('.thread__scroll .row')].some((r) => /Cancelled lane\s*B/.test(r.textContent ?? '')), 'its row in the thread')

  await t.daemon!.dispatch('thread.archive', { thread: a.id })
  await watched.until((x) => x.queued.length === 0, 'C started')
  await t.daemon!.idle(lead.id)
  expect((await lanesOf(lead.id)).map((l) => l.title)).toEqual(['C'])
}, 30_000)

it("takes a cancelled start out of what other lanes wait on by its id or its title in the plan, not another lane titled as it was started", async () => {
  await up({ tickMs: 100, cap: 1 }, [callTool('lane_start', { prompt: 'Do it', title: 'Fix' }), say('Queued.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const a = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'A' })
  await t.daemon!.send(lead.id, 'Queue Fix')
  const { queued: [fix] } = (await t.daemon!.watch<Board>(BOARD, { scope: lead.id })).value
  await t.daemon!.restart({ model: [
    callTool('board_plan', { waves: [
      { lanes: [{ ref: fix!.id, title: 'Repair' }, { ref: a.id, title: 'Fix' }] },
      { lanes: [{ ref: 'By title', after: ['repair', 'Fix'] }, { ref: 'By id', after: [fix!.id] }] },
    ] }),
    callTool('lane_archive', { thread: fix!.id }), say('Cancelled.'),
  ] })
  await t.daemon!.send(lead.id, 'Drop it')
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => !b.queued.length && Boolean(b.plan), 'cancelled')
  expect(watched.value.plan!.waves.map((w) => w.lanes)).toEqual([
    [{ ref: a.id, title: 'Fix' }], [{ ref: 'By title', after: ['Fix'] }, { ref: 'By id', after: [] }],
  ])
}, 20_000)

it('steers lane_sends into a working lane: each goes in after a step, before its turn ends', async () => {
  const work = t.hold('work')
  await up({ tickMs: 100 }, [
    // The lane: in bash until let go.
    callTool('bash', { command: work.command }),
    // The lead: two sends while it works.
    callTool('lane_send', { thread: '10', text: 'First note' }),
    callTool('lane_send', { thread: '10', text: 'Second note' }),
    say('Sent both.'),
    // The lane, in the same turn: the first note after its bash, the second after its next step.
    callTool('bash', { command: 'true' }),
    say('Handled both.'),
    // A turn of its own, had either waited for the first to end.
    say('Handled it later.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.parent.start({ parent: lead.id, title: 'Ziplines', prompt: 'Start work' })
  expect(lane.id).toBe('10')
  await watched.until((b) => b.activity[lane.id]?.subject === work.command, 'the lane in bash')

  await t.daemon!.send(lead.id, 'Nudge twice')
  await t.daemon!.idle(lead.id)
  expect(await said(lead.id, 'Sent to [Ziplines](thread:10): it takes it in after its current step.')).toBeGreaterThan(0)
  expect(watched.value.held[lane.id]).toBeUndefined()
  const { value } = await t.daemon!.call<{ value: { docs: Record<string, { items?: { mode: string }[] }> } }>('thread.watch', { thread: lane.id })
  expect(value.docs['pi.inbox']?.items?.map((item) => item.mode)).toEqual(['steer', 'steer'])

  work.release()
  await t.daemon!.waitFor(lane.id, async () => (await t.daemon!.transcript(lane.id)).includes('Handled both.'), 'the lane answered them', 10_000)
  await t.daemon!.idle(lane.id)
  const transcript = await t.daemon!.transcript(lane.id)
  expect(await said(lane.id, 'From [Lead]')).toBe(2)
  expect(transcript.indexOf('First note')).toBeLessThan(transcript.indexOf('Second note'))
  expect(transcript.indexOf('Second note')).toBeLessThan(transcript.indexOf('Handled both.'))
  expect(transcript).not.toContain('Handled it later.')
}, 25_000)

it('steers a lane waiting on the user: its note goes in once they answer, before the lane goes on', async () => {
  await up({ tickMs: 100 }, [
    // The lane asks; the lead sends it a note meanwhile; then the lane, answered, goes on with both.
    callTools({ name: 'ask_user', id: 'q', args: { question: 'Which colour?' } }),
    callTool('lane_send', { thread: '10', text: 'Keep it accessible' }),
    say('Sent.'),
    say('Blue, with enough contrast.'),
    say('Later.'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const lane = await t.parent.start({ parent: lead.id, title: 'Colours', prompt: 'Pick a colour' })
  await t.daemon!.waitFor(lane.id, (info) => info.status.state === 'blocked', 'the lane asking')

  await t.daemon!.send(lead.id, 'Nudge it')
  await t.daemon!.idle(lead.id)
  expect(await said(lead.id, 'Sent to [Colours](thread:10): it is waiting on the user, and takes it in once they answer.')).toBeGreaterThan(0)
  // Not in while the user answers.
  expect((await t.daemon!.info(lane.id)).status.state).toBe('blocked')
  expect(await t.daemon!.transcript(lane.id)).not.toContain('Keep it accessible')

  await t.daemon!.dispatch('agent-ui.answer', { id: 'q', text: 'blue' })
  await t.daemon!.waitFor(lane.id, async () => (await t.daemon!.transcript(lane.id)).includes('Blue, with enough contrast.'), 'the lane went on', 10_000)
  await t.daemon!.idle(lane.id)
  const transcript = await t.daemon!.transcript(lane.id)
  expect(transcript.indexOf('The user answered: blue')).toBeLessThan(transcript.indexOf('Keep it accessible'))
  expect(transcript.indexOf('Keep it accessible')).toBeLessThan(transcript.indexOf('Blue, with enough contrast.'))
  expect(transcript).not.toContain('Later.')
}, 25_000)

/** Paused on a usage limit, as the lead's own agent hit one. */
const PAUSED = (lead: ThreadInfo) => ({ kind: 'quota', agent: 'pi', agentTitle: 'Pi', reason: 'Usage limit', at: Date.now(), source: { thread: lead.id, title: lead.title, role: 'lead' } })

it('holds lane_sends while paused, and drops the held note from the board before it is delivered', async () => {
  const work = t.hold('work')
  await up({ tickMs: 100 }, [
    callTool('bash', { command: work.command }),
    callTool('lane_send', { thread: '10', text: 'Stale reminder' }),
    say('Held.'),
    say('Finished clean.'),
  ], [], editable({ tickMs: 100 }))
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.parent.start({ parent: lead.id, title: 'Ziplines', prompt: 'Start slow' })
  await watched.until((b) => Boolean(b.activity[lane.id]), 'the lane working')

  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: PAUSED(lead) } })
  await t.daemon!.send(lead.id, 'Queue note')
  await watched.until((b) => b.held[lane.id]?.count === 1, 'the note held')
  expect(await said(lead.id, 'is paused on a usage limit. Held your note')).toBeGreaterThan(0)

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await t.window!.until(() => pane.text().includes('1 note held'), 'the held note on the board')
  await pane.click('button[title="Drop held note (c)"]')
  await watched.until((b) => !b.held[lane.id], 'the note dropped')

  await t.daemon!.call('lead.edit', { id: lead.id, patch: { paused: null } })
  work.release()
  await t.daemon!.idle(lane.id)
  await watched.until((b) => b.reports.some((r) => r.id === lane.id), 'its report')
  expect(await said(lane.id, 'Stale reminder')).toBe(0)
}, 25_000)

it("reports a lane with its worktree's changes and merge, keeps it past the archive, and drops it when dismissed", async () => {
  const root = repo()
  await up({ tickMs: 100 }, [say('Did the lane.\nAll green.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead', cwd: root })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Lane', cwd: root, options: { worktrees: true } })
  const tree = (await t.daemon!.facts(lane)).worktrees as Worktree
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
  await t.parent.send(lane.id, 'Finish it', { from: lead.id })
  await watched.until((b) => b.reports.length === 1, 'its report')
  expect(watched.value.reports[0]).toMatchObject({
    id: lane.id, title: 'Lane', outcome: 'done', answer: 'Did the lane.\nAll green.', branch: tree.branch, work: true, merged: true,
    changes: { added: 3, removed: 1, files: [{ path: 'a.txt', added: 2, removed: 1 }, { path: 'b.txt', added: 1, removed: 0 }] },
  })

  await t.daemon!.dispatch('thread.archive', { thread: lane.id })
  await watched.until((b) => !b.changes[lane.id], 'its changes gone with it')
  expect(watched.value.reports).toHaveLength(1)
  expect(await t.daemon!.call<Lane[]>(LANES, { id: lead.id })).toEqual([{ id: lane.id, answer: null, work: true, merged: true }])

  // Landed, on main above Now, with what it changed; space shows what it said.
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = () => pane.find(`[data-key="lane:${lane.id}"]`)
  await t.window!.until(() => Boolean(row()?.querySelector('.lead-board__mark--landed')), 'the lane landed on the board')
  expect(row()!.textContent).toContain('Lane')
  expect(row()!.querySelector('.lead-board__totals')!.textContent).toBe('+3 −1')
  expect(row()!.querySelector('.lead-board__inspect')).toBeNull()
  expect(row()!.textContent).not.toContain('Did the lane.')
  expect(row()!.compareDocumentPosition(pane.find('.lead-board__now')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(row()!.querySelector('.lead-board__mark--landed')).toBeTruthy()
  pane.find('.lead-board')!.focus()
  await t.window!.key(' ')
  await t.window!.until(() => pane.text().includes('Did the lane.'), 'what it said, opened')
  expect(row()!.textContent).toContain('landed')
  expect(row()!.textContent).toContain('2 files')
  await pane.click('button[aria-label="Dismiss"]')
  await watched.until((b) => b.reports.length === 0, 'dismissed')
  await t.window!.until(() => Boolean(pane.find('.lead-board__now') && !pane.find('.lead-board__row')), 'the board empty: Now alone')
  await ticks(3)
  expect(watched.value.reports).toEqual([])
}, 30_000)

it('takes a later report over an earlier one, and dismisses all at once', async () => {
  await up({ tickMs: 100 }, [say('echo: First from one'), say('echo: From two'), say('echo: Then from one')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const one = await t.parent.start({ parent: lead.id, title: 'One', prompt: 'First from one' })
  await t.daemon!.idle(one.id)
  const two = await t.parent.start({ parent: lead.id, title: 'Two', prompt: 'From two' })
  await t.daemon!.idle(two.id)
  await watched.until((b) => b.reports.length === 2, 'both reported')
  expect(watched.value.reports.map((r) => [r.title, r.answer]).sort()).toEqual([['One', 'echo: First from one'], ['Two', 'echo: From two']])
  await t.parent.send(one.id, 'Then from one', { from: lead.id })
  await watched.until((b) => b.reports[0]?.answer === 'echo: Then from one', 'the later report')
  expect(watched.value.reports.map((r) => [r.title, r.answer])).toEqual([['One', 'echo: Then from one'], ['Two', 'echo: From two']])
  await t.daemon!.dispatch('lead.dismiss', { id: lead.id })
  await watched.until((b) => b.reports.length === 0, 'all dismissed')
  await ticks(3)
  expect(watched.value.reports).toEqual([])
})

it("lands a lane here by fast-forwarding main onto its branch, or rebasing it onto main once main moved past it", async () => {
  await up({ tickMs: 100 }, [
    callTool('lane_land', { thread: '{{thread:Fix}}' }), say('Landed.'),
    callTool('lane_land', { thread: '{{thread:More}}' }), say('Rebased.'),
    callTool('lane_archive', { thread: '{{thread:More}}' }), say('Archived.'),
  ])
  const root = repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const start = (title: string) => t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title, options: { worktrees: true } })
  const commit = (cwd: string, file: string, email = 't@t') => {
    writeFileSync(join(cwd, file), `${file}\n`)
    git(cwd, 'add', file)
    git(cwd, '-c', `user.email=${email}`, '-c', 'user.name=t', 'commit', '-qm', file)
    return git(cwd, 'rev-parse', 'HEAD').trim()
  }
  const answered = async () => (await t.daemon!.toolCalls(lead.id)).at(-1)?.result?.text
  const fix = await start('Fix')
  const fixTree = fix.facts!.worktrees as Worktree
  const tip = commit(fixTree.path, 'fix.md')
  await t.daemon!.send(lead.id, `Land [Fix](thread:${fix.id})`)
  expect(await answered()).toMatch(new RegExp(`^Landed \\[Fix\\]\\(thread:${fix.id}\\): main \\w{8} → ${tip.slice(0, 8)}, 1 commit from ${fixTree.branch}\\.`))
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(tip)

  // Main moved on since More left it, in other files: More's two commits rebased onto it, by their author, and landed.
  const more = await start('More')
  const moreTree = more.facts!.worktrees as Worktree
  commit(moreTree.path, 'more.md', 'lane@t')
  const moreTip = commit(moreTree.path, 'more2.md', 'lane@t')
  const moved = commit(root, 'moved.md')
  // On the board, ready to land; landed by the lead, landed there too, though the lane itself did nothing since.
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = () => pane.find(`[data-key="lane:${more.id}"]`)
  await t.window!.until(() => row()?.textContent?.includes('ready to land') ?? false, 'More ready to land on the board')
  await t.daemon!.send(lead.id, `Land [More](thread:${more.id})`)
  await t.window!.until(() => Boolean(row()?.querySelector('.lead-board__mark--landed')), 'More landed on the board')
  const landed = git(root, 'rev-parse', 'HEAD').trim()
  expect(await answered()).toBe(`Landed [More](thread:${more.id}): rebased 2 commits of ${moreTree.branch} onto main ${moved.slice(0, 8)} → ${landed.slice(0, 8)}. lane_archive it when you're done with it.`)
  expect(git(root, 'log', '--format=%s %ae', `${moved}..main`).trim().split('\n')).toEqual(['more2.md lane@t', 'more.md lane@t'])
  expect(git(root, 'status', '--porcelain').trim()).toBe('')
  // Nothing of the rebase left behind, and the lane's own branch and worktree as they were; its branch counts as merged.
  expect(git(root, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(3)
  expect(git(moreTree.path, 'rev-parse', 'HEAD').trim()).toBe(moreTip)
  expect(await t.daemon!.call('worktrees.status', { thread: more.id })).toMatchObject({ merged: true, tip: moreTip })
  expect(await said(more.id, 'Rebase')).toBe(0)

  // Archived: its worktree removed and its branch deleted, as for any landed lane.
  await t.daemon!.send(lead.id, `Archive [More](thread:${more.id})`)
  await t.daemon!.until(async () => !existsSync(moreTree.path), 'its worktree removed')
  expect(git(root, 'branch', '--list', moreTree.branch).trim()).toBe('')
}, 30_000)

it("shows a lane it reported before the lead landed it, rebased, as landed: archived too", async () => {
  const held = t.hold('more')
  // Each thread's turns its own (by its first message), as the lead and its lane ask at once.
  const lead_ = (turn: Turn) => ({ ...turn, thread: 'Start more' })
  const lane = (turn: Turn) => ({ ...turn, thread: 'Do more' })
  await up({ tickMs: 100 }, [
    lead_(callTool('lane_start', { title: 'More', prompt: 'Do more', worktree: true })), lead_(say('Started.')),
    lane(callTool('bash', { command: `${held.command} >/dev/null; echo more > more.md && git add more.md && git -c user.email=t@t -c user.name=t commit -qm more` })),
    lane(say('More done.')),
    lead_(callTool('lane_land', { thread: '{{thread:More}}' })), lead_(say('Landed More.')),
  ])
  const root = repo()
  const lead = await t.daemon!.thread('Start more', { cwd: root, title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.waitFor(lead.id, async () => (await lanesOf(lead.id)).length === 1, 'More started')
  const [more] = await lanesOf(lead.id) as [ThreadInfo]
  // Main moves past it while it works: landing it rebases it.
  writeFileSync(join(root, 'moved.md'), 'moved\n')
  git(root, 'add', '.')
  git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'moved')
  held.release()
  // Reported (its branch not merged yet); the lead, told, lands it.
  await watched.until((b) => b.reports[0]?.id === more.id, 'its report')
  expect(watched.value.reports[0]!.merged).toBe(false)
  await t.daemon!.send(lead.id, 'More reported.')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Landed More.')) > 0, 'landed by the lead')
  expect(git(root, 'log', '--format=%s', '-2').trim().split('\n')).toEqual(['more', 'moved'])

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = () => pane.find(`[data-key="lane:${more.id}"]`)
  const landed = () => Boolean(row()?.querySelector('.lead-board__mark--landed')) && !row()!.textContent!.includes('not merged')
  await t.window!.until(landed, 'landed on the board')
  await t.daemon!.dispatch('thread.archive', { thread: more.id })
  await t.window!.until(() => Boolean(row()?.querySelector('.lead-board__mark--landed')), 'archived, still on the board')
  expect(landed()).toBe(true)
}, 40_000)

it('sends a lane here back to rebase when its branch conflicts with main, naming the files, and moves nothing', async () => {
  await up({ tickMs: 100 }, [say('Ready'), callTool('lane_land', { thread: '{{thread:Clash}}' }), say('Sent back.')])
  const root = repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const clash = await t.parent.start({ parent: lead.id, cwd: root, title: 'Clash', prompt: 'Start', options: { worktrees: true } })
  await t.daemon!.idle(clash.id)
  const tree = clash.facts!.worktrees as Worktree
  const change = (cwd: string, text: string) => {
    writeFileSync(join(cwd, 'a.txt'), text)
    git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', text.trim())
    return git(cwd, 'rev-parse', 'HEAD').trim()
  }
  const tip = change(tree.path, 'lane\n')
  const moved = change(root, 'main\n')
  const trees = git(root, 'worktree', 'list').trim()
  await t.daemon!.send(lead.id, `Land [Clash](thread:${clash.id})`)
  expect((await t.daemon!.toolCalls(lead.id)).at(-1)?.result?.text).toBe(`Not landed: [Clash](thread:${clash.id})'s ${tree.branch} conflicts with main (${moved.slice(0, 8)}) ` +
    'in `a.txt`, so it can\'t be rebased here. Sent it back to rebase onto main; land it again once it reports.')
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(moved)
  expect(git(root, 'status', '--porcelain').trim()).toBe('')
  expect(git(root, 'worktree', 'list').trim()).toBe(trees)
  expect(git(tree.path, 'rev-parse', 'HEAD').trim()).toBe(tip)
  expect(await said(clash.id, `rebasing ${tree.branch} onto it conflicts in \`a.txt\`. Rebase it onto \`main\` yourself`)).toBeGreaterThan(0)
}, 20_000)

it("lands nothing while the lane has uncommitted work, or the main checkout is off main or has changes to what it changes", async () => {
  await up({ tickMs: 100 }, [
    callTool('lane_land', { thread: '{{thread:Fix}}' }), say('Uncommitted.'),
    callTool('lane_land', { thread: '{{thread:Fix}}' }), say('Off main.'),
    callTool('lane_land', { thread: '{{thread:Fix}}' }), say('In the way.'),
    callTool('lane_land', { thread: '{{thread:Fix}}' }), say('Landed.'),
  ])
  const root = repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix', options: { worktrees: true } })
  const tree = fix.facts!.worktrees as Worktree
  writeFileSync(join(tree.path, 'fix.md'), 'fix\n')
  git(tree.path, 'add', 'fix.md')
  git(tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'fix')
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()
  const before = git(root, 'rev-parse', 'HEAD').trim()
  const answered = async () => (await t.daemon!.toolCalls(lead.id)).at(-1)?.result?.text

  // Left uncommitted in its worktree: named, nothing landed.
  writeFileSync(join(tree.path, 'forgot.md'), 'forgot\n')
  await t.daemon!.send(lead.id, `Land [Fix](thread:${fix.id})`)
  expect(await answered()).toContain("[Fix](thread:" + fix.id + ") has uncommitted changes in its worktree (`forgot.md`), which landing would leave behind")
  git(tree.path, 'add', 'forgot.md')
  git(tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'forgot')
  const last = git(tree.path, 'rev-parse', 'HEAD').trim()
  expect(last).not.toBe(tip)

  // The main checkout on another branch: that's not main, and nothing moves.
  git(root, 'checkout', '-q', '-b', 'elsewhere')
  await t.daemon!.send(lead.id, `Land [Fix](thread:${fix.id})`)
  expect(await answered()).toContain(`is on branch elsewhere, not main: switch it back to main first`)
  git(root, 'checkout', '-q', 'main')

  // Uncommitted in the main checkout, in a file the branch changes too: named; one it doesn't change is no matter.
  writeFileSync(join(root, 'fix.md'), 'mine\n')
  writeFileSync(join(root, 'other.md'), 'other\n')
  await t.daemon!.send(lead.id, `Land [Fix](thread:${fix.id})`)
  expect(await answered()).toContain('has uncommitted changes to `fix.md`, which [Fix](thread:')
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before)
  git(root, 'clean', '-qf', 'fix.md')

  await t.daemon!.send(lead.id, `Land [Fix](thread:${fix.id})`)
  expect(await answered()).toMatch(/^Landed \[Fix\]/)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(last)
  expect(git(root, 'status', '--porcelain').trim()).toBe('?? other.md')
}, 20_000)

it("lands nothing on short proof: a check run before the lane's last edit is named, and it lands anyway when told", async () => {
  await up({ tickMs: 100 }, [
    // The lane: its check, then an edit after it, committed; its report.
    callTool('bash', { command: 'pnpm typecheck' }),
    callTool('write', { path: 'late.ts', content: 'late\n' }),
    callTool('bash', { command: 'git add late.ts && git -c user.email=t@t -c user.name=t commit -qm late' }),
    say('Typecheck passes.'),
    // The lead.
    callTool('lane_land', { thread: '{{thread:Fix}}' }), say('Short.'),
    callTool('lane_land', { thread: '{{thread:Fix}}', anyway: true }), say('Landed.'),
  ])
  const root = repo()
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fix', private: true, scripts: { typecheck: 'true' } }))
  git(root, 'add', 'package.json')
  git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'scripts')
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const fix = await t.parent.start({ parent: lead.id, cwd: root, title: 'Fix', prompt: 'Fix it', options: { worktrees: true } })
  await t.daemon!.idle(fix.id)
  const tree = fix.facts!.worktrees as Worktree
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()
  const before = git(root, 'rev-parse', 'HEAD').trim()
  expect(tip).not.toBe(before)
  const answered = async () => (await t.daemon!.toolCalls(lead.id)).at(-1)?.result?.text

  await t.daemon!.send(lead.id, `Land [Fix](thread:${fix.id})`)
  expect(await answered()).toBe(`Not landed: [Fix](thread:${fix.id})'s proof falls short: \`pnpm typecheck\` ran before its last edit. ` +
    "Ask it to run them again (lane_send), or land it anyway (anyway: true) if you know why they needn't.")
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(before)
  await t.daemon!.send(lead.id, 'Land it anyway')
  expect(await answered()).toMatch(/^Landed \[Fix\]/)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(tip)
}, 20_000)

it('retires a queued start refused before creation and admits its successor', async () => {
  const daemon = await up({ tickMs: 100, cap: 1 }, [
    callTool('lane_start', { title: 'Bad', prompt: 'Bad', cwd: join(t.dir('lane-'), 'missing') }),
    callTool('lane_start', { title: 'Good', prompt: 'Good' }), say('Queued.'), say('Done.'), say('Noted.'),
  ])
  const lead = await daemon.thread(undefined, { title: 'Lead' })
  const a = await daemon.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'A' })
  await daemon.send(lead.id, 'Queue both')
  await daemon.dispatch('thread.archive', { thread: a.id })
  await daemon.waitFor(lead.id, async () => (await said(lead.id, 'from the queue.')) > 0, 'successor started')
  expect(await lanesOf(lead.id)).toMatchObject([{ title: 'Good' }])
  const entries = JSON.parse(await daemon.transcript(lead.id)) as { kind: string; data?: { text?: string } }[]
  expect(entries.filter((e) => e.kind === 'superego.note' && e.data?.text?.includes('No folder'))).toHaveLength(1)
}, 20_000)

it('holds an interrupted queued launch across restart without dispatching its successor', async () => {
  const daemon = t.daemon = await testDaemon({ profileName: 'lead', profile: interrupted('before'), extensions: bundled, model: [
    callTool('lane_start', { title: 'B', prompt: 'Do B' }), callTool('lane_start', { title: 'C', prompt: 'Do C' }), say('Queued.'), say('Noted.'),
  ] })
  const lead = await daemon.thread(undefined, { title: 'Lead' })
  const a = await daemon.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'A' })
  await daemon.send(lead.id, 'Queue B and C')
  await daemon.dispatch('thread.archive', { thread: a.id })
  await daemon.waitFor(lead.id, async () => (await said(lead.id, 'Interrupted before dispatch')) > 0, 'interrupted')
  const [b] = (await daemon.call<{ queue: { id: string }[] }>('lead.saved', { id: lead.id })).queue
  await daemon.restart({ model: [callTool('lane_archive', { thread: b!.id }), say('Kept.'), say('Done.'), say('Noted.')] })
  // It may be running: not cancelled.
  await daemon.send(lead.id, 'Cancel B')
  expect((await daemon.toolCalls(lead.id)).at(-1)!.result!.text).toContain('"B" can\'t be cancelled: it may have started')
  await ticks(4)
  expect(await daemon.call('lead.saved', { id: lead.id })).toMatchObject({ queue: [
    { args: { title: 'B' }, launching: { id: expect.any(String) } }, { args: { title: 'C' } },
  ] })
  expect((JSON.parse(await daemon.transcript(lead.id)) as { kind: string; data?: { text?: string } }[]).filter((e) => e.kind === 'superego.note' && e.data?.text?.includes('Interrupted before dispatch'))).toHaveLength(1)
  const { queue } = await daemon.call<{ queue: { id: string }[] }>('lead.saved', { id: lead.id })
  const release = (request: string) => daemon.dispatch('lead.releaseSlot', { id: lead.id, request })
  await expect(release(queue[1]!.id)).rejects.toThrow()
  await release(queue[0]!.id)
  await expect(release(queue[0]!.id)).rejects.toThrow()
  await daemon.waitFor(lead.id, async () => (await lanesOf(lead.id)).some((l) => l.title === 'C'), 'successor started')
}, 20_000)

it('recovers the right local start from its opening message, not its title', async () => {
  const daemon = t.daemon = await testDaemon({ profileName: 'lead', profile: interrupted('local'), extensions: bundled, model: [
    callTool('lane_start', { title: 'Same', prompt: 'Do B' }), say('Queued.'), say('Done.'),
  ] })
  const lead = await daemon.thread(undefined, { title: 'Lead' })
  const a = await daemon.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Same' })
  await daemon.send(lead.id, 'Queue B')
  await daemon.dispatch('thread.archive', { thread: a.id })
  await daemon.waitFor(lead.id, async () => (await said(lead.id, 'from the queue.')) > 0, 'accepted start recovered')
  const lanes = await lanesOf(lead.id)
  expect(lanes).toHaveLength(1)
  expect(await daemon.transcript(lead.id)).toContain(`Started [Same](thread:${lanes[0]!.id})`)
  expect(await daemon.call('lead.saved', { id: lead.id })).toMatchObject({ queue: [] })
}, 20_000)
