// Lead's lanes on another machine, with two real daemons (./harness.ts's `upWithBox`): the lead's ("mac") reaching
// "box", a project checked out on both.
// - lane_start({ machine }): started there for the lead (parentAt), in a worktree from mac's main mirrored there, its
//   brief saying how it lands; the cap is each machine's;
// - the tick: the lead woken once for each report (finished, failed, asking), a machine gone away said once;
// - lane_send, lane_read and lane_list reach it there;
// - lane_land: its branch fetched and main fast-forwarded here, rebased onto main first when main moved; lane_archive cleans up there.
import { existsSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { DaemonApi, DaemonExtension, MachineEntry, ProjectSettingInfo, ThreadInfo, Worktree } from 'superego'
import { callTool, callTools, fail, say } from 'superego/testing'
import { decidedIn, laneMachine, mayRunOn } from '../remote.ts'
import { BOARD, LANES, type Board, type Lane } from '../shared.ts'
import { daemonId, git, interrupted, leadTest, linkedProject, ticks } from './harness.ts'

const t = leadTest()
/** How many times `text` is in a thread's transcript, as its JSON has it (quotes and new lines escaped). */
const said = (thread: string, text: string) => t.said(thread, JSON.stringify(text).slice(1, -1))
/** The notices a thread was told (the tick's): what each said, and whether it woke it. */
const notes = async (thread: string) => (JSON.parse(await t.daemon!.transcript(thread)) as { kind: string; data?: { text?: string; wake?: boolean } }[])
  .filter((e) => e.kind === 'superego.note' && e.data?.text).map((e) => ({ text: e.data!.text!, wake: Boolean(e.data!.wake) }))
/** How many of the notices a thread was told have `text` in them. */
const told = async (thread: string, text: string) => (await notes(thread)).filter((n) => n.text.includes(text)).length


/** A bash call committing `file` in the lane's worktree, as a lane does its work. */
const commitIn = (file: string) => callTool('bash', { command: `echo ${file} > ${file} && git add ${file} && git -c user.email=t@t -c user.name=t commit -qm ${file}` })

/** A commit of `file` in `cwd`: its sha. */
function commit(cwd: string, file: string) {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, 'add', file)
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD').trim()
}

const project = () => linkedProject(t)

/** The lanes box has for a lead of mac's. */
const boxLanes = async () => (await t.box!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
/** What the lead's last tool call answered. */
const result = async (lead: string) => (await t.daemon!.toolCalls(lead)).at(-1)?.result?.text
/** A machine as mac's daemon has it, by its link id ('local': mac's own). */
const machineOf = async (id: string) => {
  const { sub, value } = await t.daemon!.call<{ sub: string; value: MachineEntry[] }>('machines.watch', {})
  await t.daemon!.call('unwatch', { sub })
  return value.find((m) => m.id === id)!
}
const macId = async () => (await machineOf('local')).machine!.id
/** What mac's main is called in box's checkout: by mac's daemon id, whatever mac is named. */
const mirror = async () => `refs/superego/mirrors/${await macId()}/main`

it("starts a lane there for the lead, in a worktree from mac's main, and wakes the lead once when it finishes", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Fix the dates', title: 'Dates', machine: 'box', worktree: true }), say('Started.'),
    say('Noted.'),
  ], [say('Dates fixed.\n\nAll green.')])
  const { here } = await project()
  // Unpushed work on mac's main: the lane starts from it.
  const unpushed = commit(here, 'unpushed.md')
  const lead = await t.daemon!.thread('Fix the dates there', { cwd: here, title: 'Lead' })
  const calls = await t.daemon!.toolCalls(lead.id)
  expect(calls[0]!.result!.text).toMatch(new RegExp(`^Started "Dates" \\(thread \\d+ on box\\) \\(id \\d+\\)\\. Its worktree starts from ${await mirror()}, .* 1 of 4 lanes at work on box\\.$`))

  const [lane] = await boxLanes()
  expect(lane!.parentAt).toEqual({ machine: await macId(), thread: lead.id })
  expect(lane!.parent).toBeUndefined()
  expect(lane!.without ?? []).not.toContain('thread-tools')
  const tree = lane!.facts!.worktrees as Worktree
  expect(tree.base).toBe(unpushed)
  expect(existsSync(join(tree.path, 'unpushed.md'))).toBe(true)
  // Its brief says how it lands: onto the mirror, never merging or pushing.
  const brief = await t.box!.transcript(lane!.id)
  expect(brief).toContain(`rebase onto \`${await mirror()}\``)
  expect(brief).toContain('Never merge into main and never push')

  const report = `"Dates" (thread ${lane!.id} on box) finished.\n\nDates fixed.`
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, report)) > 0, 'the lead told it finished')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted.')) > 0, 'the lead woken')
  await t.daemon!.idle(lead.id)
  await ticks(5)
  expect(await told(lead.id, report)).toBe(1)
}, 30_000)

it('wakes the lead once when a lane there fails, and once when it asks something', async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Break', title: 'Breaks', machine: 'box' }), say('Started.'),
    say('Noted the failure.'),
    callTool('lane_start', { prompt: 'Ask', title: 'Asks', machine: 'box' }), say('Started.'),
    say('Noted the question.'),
  ], [
    fail('400 Bad request: nope'),
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
  ])
  const { here } = await project()
  const lead = await t.daemon!.thread('Start one that breaks', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted the failure.')) > 0, 'the lead woken by the failure')
  const [breaks] = await boxLanes()
  expect(await told(lead.id, `"Breaks" (thread ${breaks!.id} on box) errored (`)).toBe(1)

  await t.daemon!.send(lead.id, 'Start one that asks')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted the question.')) > 0, 'the lead woken by the question')
  const asks = (await boxLanes()).find((l) => l.title === 'Asks')!
  expect(asks.status.state).toBe('blocked')
  const asked = `"Asks" (thread ${asks.id} on box) is waiting on a question`
  expect(await told(lead.id, asked)).toBe(1)
  await t.daemon!.idle(lead.id)
  await ticks(5)
  expect(await told(lead.id, asked)).toBe(1)
  expect(await told(lead.id, 'errored (')).toBe(1)
}, 30_000)

it("stops reporting a lane there once the user takes it over there, saying so once", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Fix the dates', title: 'Dates', machine: 'box' }), say('Started.'),
    say('Noted.'), say('Fine.'), say('More than asked.'),
  ], [say('Dates fixed.'), say('zz-mine')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Fix the dates there', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, 'finished.')) > 0, 'the lead told it finished')
  await t.daemon!.idle(lead.id)
  const [lane] = await boxLanes()
  // Claimed by the lead as it reads it: quiet there.
  expect((await t.box!.info(lane!.id)).quiet).toBe(true)

  // The user writes to it there: theirs, its answer not the lead's business.
  await t.box!.send(lane!.id, 'Mine now')
  await t.box!.idle(lane!.id)
  const taken = `"Dates" (thread ${lane!.id} on box) is the user's now (they wrote to it on box): it isn't reported to you any more.`
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, taken)) > 0, 'the lead told it was taken over')
  await t.daemon!.idle(lead.id)
  await ticks(5)
  expect(await told(lead.id, taken)).toBe(1)
  expect(await told(lead.id, 'finished.')).toBe(1)
  expect((await t.box!.info(lane!.id)).quiet).toBeUndefined()
}, 30_000)

it("hears a lane there change at once, not on the tick's interval", async () => {
  const build = t.hold('build')
  // An hour between ticks: only the lane's change there can move the lead's.
  await t.upWithBox({ tickMs: 3_600_000 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    say('Noted.'),
  ], [callTool('bash', { command: build.command }), say('Built.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  await t.box!.until(async () => (await boxLanes())[0]?.status.state === 'working', 'the lane working')
  await t.daemon!.idle(lead.id)
  build.release()
  const [lane] = await boxLanes()
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, `"Build" (thread ${lane!.id} on box) finished.\n\nBuilt.`)) > 0, 'the lead told at once')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted.')) > 0, 'the lead woken')
}, 30_000)

it('says a machine went away once it has stayed away, judging none of its lanes meanwhile, and that it is back without waking the lead for that alone', async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100, stallMs: 400, awayMs: 300 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    say('Noted.'), say('Noted.'), say('Noted.'),
  ], [callTool('bash', { command: build.command }), say('Built.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  await t.box!.until(async () => (await boxLanes())[0]?.status.state === 'working', 'the lane working')
  const away = "box is unreachable (since "
  const gone = "): its lane there can't be read until it's back."
  const back = "box is back (unreachable since "
  const again = '): its lane there is read again.'
  // Away for longer than a stall: told it's away, once, and nothing of its lane.
  await t.box!.restart({
    model: [say('Built.')],
    whileStopped: async () => {
      await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, away)) > 0, 'told box is away')
      await ticks(8)
    },
  })
  expect(await told(lead.id, away)).toBe(1)
  expect(await told(lead.id, gone)).toBe(1)
  expect(await told(lead.id, 'has made no progress')).toBe(0)
  // Back: said once, and its lane's read again; it woke the lead only with something else to tell (its lane's report).
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, back)) > 0, 'told box is back')
  await ticks(5)
  expect(await told(lead.id, back)).toBe(1)
  expect(await told(lead.id, again)).toBe(1)
  expect(await told(lead.id, away)).toBe(1)
  const [said] = (await notes(lead.id)).filter((n) => n.text.includes(back))
  if (said!.wake) expect(said!.text.split('\n\n').length).toBeGreaterThan(1)
}, 30_000)

it("says nothing of a machine away only for a moment (a laptop waking before its links are back)", async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100, awayMs: 60_000 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    say('Noted.'), say('Noted.'),
  ], [callTool('bash', { command: build.command }), say('Built.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  await t.box!.until(async () => (await boxLanes())[0]?.status.state === 'working', 'the lane working')
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.box!.restart({
    model: [say('Built.')],
    // Drawn away on the board at once, but not told.
    whileStopped: async () => { await board.until((b) => Boolean(b.unreachable && Object.keys(b.unreachable).length), 'away on the board') },
  })
  await board.until((b) => !b.unreachable, 'back on the board')
  await board.stop()
  await ticks(5)
  expect(await told(lead.id, 'is unreachable')).toBe(0)
  expect(await told(lead.id, 'is back')).toBe(0)
}, 30_000)

it('reaches a lane there to steer it with a note, read it and list it, by its id alone', async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    callTool('lane_send', { thread: '2', text: 'Also the docs' }), say('Sent.'),
    callTool('lane_read', { thread: '2' }), say('Read.'),
    callTool('lane_list', {}), say('Listed.'),
    say('Noted.'), say('Noted.'),
  ], [callTool('bash', { command: build.command }), say('Built, docs too.'), say('Docs later.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  const [lane] = await boxLanes()
  // Its id is one a thread here has too (the lead's own): the lead's lanes are looked at first.
  expect(lane!.id).toBe('2')
  await t.box!.waitFor(lane!.id, (info) => info.status.state === 'working', 'the lane working')

  await t.daemon!.send(lead.id, 'Tell it about the docs')
  const name = `"Build" (thread 2 on box)`
  const results = async () => (await t.daemon!.toolCalls(lead.id)).map((c) => c.result?.text ?? '')
  expect((await results()).at(-1)).toBe(`Sent to ${name}: it takes it in after its current step.`)
  await t.daemon!.send(lead.id, 'Read it')
  const read = (await results()).at(-1)!
  expect(read).toContain(`${name} (id 2): working`)
  expect(read).toContain('Machine: box')
  expect(read).toContain(`In: bash · ${build.command}`)
  expect(read).not.toContain('Held note')
  await t.daemon!.send(lead.id, 'List them')
  expect((await results()).at(-1)).toMatch(/^- "Build" \(thread 2 on box\) \(id 2, on box\): working, [^[]*$/)

  // Its step done, the note goes in, signed as the lead's, and the lane answers it in the same turn.
  build.release()
  await t.box!.waitFor(lane!.id, async () => (await t.box!.transcript(lane!.id)).includes('Built, docs too.'), 'the note delivered')
  await t.box!.idle(lane!.id)
  const transcript = await t.box!.transcript(lane!.id)
  expect(transcript).not.toContain('Docs later.')
  expect(transcript.indexOf('Also the docs')).toBeLessThan(transcript.indexOf('Built, docs too.'))
  expect(transcript).toContain(JSON.stringify(`From the thread that started you, "Lead" (thread ${lead.id} on ${hostname().split('.')[0]}):\n\nAlso the docs`).slice(1, -1))
}, 30_000)

it('lands a lane there by fast-forwarding main here, and archiving it cleans up there', async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A', machine: 'box', worktree: true }), say('Started A.'),
    say('Noted A.'),
    callTool('lane_land', { thread: '2' }), say('Landed A.'),
    callTool('lane_archive', { thread: '2' }), say('Archived A.'),
    callTool('lane_list', {}), say('None left.'),
  ], [commitIn('a.md'), say('A done.')])
  const { here, there } = await project()
  const lead = await t.daemon!.thread('Start A', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
  const [a] = await boxLanes()
  expect(a!.id).toBe('2')
  const tree = a!.facts!.worktrees as Worktree
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()
  expect(git(tree.path, 'log', '-1', '--format=%s').trim()).toBe('a.md')
  const before = git(here, 'rev-parse', 'HEAD').trim()

  // Landed: main here is the lane's tip, the mirror there too, so its branch is merged there; no fetched ref left here.
  await t.daemon!.send(lead.id, 'Land A')
  expect(await result(lead.id)).toBe(`Landed "A" (thread 2 on box): main ${before.slice(0, 8)} → ${tip.slice(0, 8)}, 1 commit from ${tree.branch}. lane_archive it when you're done with it.`)
  expect(git(here, 'rev-parse', 'HEAD').trim()).toBe(tip)
  expect(git(here, 'status', '--porcelain').trim()).toBe('')
  expect(git(there, 'rev-parse', await mirror()).trim()).toBe(tip)
  expect(git(here, 'for-each-ref', 'refs/superego').trim()).toBe('')
  expect(await t.box!.call('worktrees.status', { thread: a!.id })).toMatchObject({ merged: true, tip })

  // Archived there: its worktree removed and its branch deleted, and the lead has no lanes left.
  await t.daemon!.send(lead.id, 'Archive A')
  expect((await t.box!.info(a!.id)).archived).toBe(true)
  expect(existsSync(tree.path)).toBe(false)
  expect(git(there, 'branch', '--list', tree.branch).trim()).toBe('')
  await t.daemon!.send(lead.id, 'List them')
  expect(await result(lead.id)).toBe('No lanes running or queued.')
}, 30_000)

it('rebases a lane there whose branch main moved past onto main here and lands it; archiving it cleans up there', async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do B', title: 'B', machine: 'box', worktree: true }), say('Started B.'),
    say('Noted B.'),
    callTool('lane_land', { thread: '2' }), say('Landed B.'),
    callTool('lane_archive', { thread: '2' }), say('Archived B.'),
  ], [commitIn('b.md'), say('B done.')])
  const { here, there } = await project()
  const lead = await t.daemon!.thread('Start B', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted B.')) > 0, 'B reported')
  const [b] = await boxLanes()
  const tree = b!.facts!.worktrees as Worktree
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()
  // Main moves on here after B left it.
  const moved = commit(here, 'moved.md')
  await t.daemon!.send(lead.id, 'Land B')
  const landed = git(here, 'rev-parse', 'HEAD').trim()
  expect(await result(lead.id)).toBe(`Landed "B" (thread 2 on box): rebased 1 commit of ${tree.branch} onto main ${moved.slice(0, 8)} → ${landed.slice(0, 8)}. ` +
    "lane_archive it when you're done with it.")
  expect(git(here, 'log', '--format=%s', `${moved}..main`).trim()).toBe('b.md')
  expect(git(here, 'for-each-ref', 'refs/superego').trim()).toBe('')
  // The mirror there is main as it is now; the lane's branch there as it was, said merged, and the lane not woken.
  expect(git(there, 'rev-parse', await mirror()).trim()).toBe(landed)
  expect(git(tree.path, 'rev-parse', 'HEAD').trim()).toBe(tip)
  expect(await t.box!.call('worktrees.status', { thread: b!.id })).toMatchObject({ merged: true, tip })
  expect(await t.box!.transcript(b!.id)).not.toContain('Rebase')

  // Archived there: its worktree removed and its branch deleted.
  await t.daemon!.send(lead.id, 'Archive B')
  expect((await t.box!.info(b!.id)).archived).toBe(true)
  expect(existsSync(tree.path)).toBe(false)
  expect(git(there, 'branch', '--list', tree.branch).trim()).toBe('')
}, 30_000)

it('keeps the lane cap for each machine: a full machine queues its lanes, another still starts them', async () => {
  const one = t.hold('one')
  await t.upWithBox({ tickMs: 100, cap: 1 }, [
    callTools(
      { name: 'lane_start', args: { prompt: 'One', title: 'One', machine: 'box' } },
      { name: 'lane_start', args: { prompt: 'Two', title: 'Two', machine: 'box' } },
      { name: 'lane_start', args: { prompt: 'Here', title: 'Here too' } },
    ),
    say('Started.'),
    say('Noted.'), say('Noted.'), say('Noted.'),
  ], [callTool('bash', { command: one.command }), say('One done.'), say('Two done.')])
  const { here } = await project()
  // A lane here takes this machine's one slot.
  const lead = await t.daemon!.thread(undefined, { cwd: here, title: 'Lead' })
  await t.daemon!.call('thread.start', { parent: lead.id, title: 'Here', cwd: here })
  await t.daemon!.send(lead.id, 'Start three')
  const [first, second, third] = (await t.daemon!.toolCalls(lead.id)).map((c) => c.result?.text ?? '')
  expect(first).toMatch(/^Started "One" \(thread \d+ on box\) \(id \d+\)\. Its worktree starts from .* 1 of 1 lanes at work on box\.$/)
  expect(second).toMatch(/^Queued as queued-\w+: 1 of 1 lanes at work on box\./)
  expect(third).toMatch(/^Queued as queued-\w+: 1 of 1 lanes at work\./)

  // One done: Two starts there; the lane here still holds this machine's slot.
  one.release()
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, 'Started "Two" (thread ')) > 0, 'Two started from the queue')
  expect((await boxLanes()).map((l) => l.title).sort()).toEqual(['One', 'Two'])
  expect((await t.daemon!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parent === lead.id).map((l) => l.title)).toEqual(['Here'])
}, 30_000)

it("starts a project's lanes on the machine it names for them (Project settings), unless told \"here\"; offered only machines lanes may run on", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'There', title: 'There' }),
    callTool('lane_start', { prompt: 'Here', title: 'Here', machine: 'here' }), say('Started both.'),
    say('Noted.'), say('Noted.'), say('Noted.'),
  ], [say('Done there.')])
  const { here } = await project()
  const boxId = (await machineOf(t.daemon!.reached('box'))).machine!.id
  // Lead's daemon half set up, with a lead here.
  const lead = await t.daemon!.thread(undefined, { cwd: here, title: 'Lead' })
  // Offered as a project setting, each machine's own, its choices the machines this one reaches, by name.
  const declared = await t.daemon!.watch<ProjectSettingInfo[]>('project.settings')
  const offered = await declared.until((all) => all.some((s) => s.key === 'leadLanesMachine'), 'offered')
  expect(offered.find((s) => s.key === 'leadLanesMachine')).toMatchObject({
    title: 'Lanes run on', machine: true, schema: { anyOf: [{ const: boxId, title: 'box' }] },
  })
  await t.daemon!.dispatch('project.update', { id: 'remote-lanes', here: { leadLanesMachine: boxId } })

  await t.daemon!.send(lead.id, 'Start two')
  const [there, local] = (await t.daemon!.toolCalls(lead.id)).map((c) => c.result?.text ?? '')
  expect(there).toMatch(/^Started "There" \(thread \d+ on box\)/)
  expect(local).toMatch(/^Started \[Here\]\(thread:\d+\)/)
  expect((await boxLanes()).map((l) => l.title)).toEqual(['There'])
  expect((await t.lanesOf(lead.id)).map((l) => l.title)).toEqual(['Here'])

  // Lanes may run on no other machine: nothing to pick, so it isn't offered.
  await t.daemon!.dispatch('settings.set', { key: 'lead.laneMachines', value: 'none' })
  await declared.until((all) => !all.some((s) => s.key === 'leadLanesMachine'), 'withdrawn')
  await declared.stop()
}, 30_000)

it('lets lanes run on the machines Settings → Agents & Profiles → Lanes may run on names: every one when empty, none for none', () => {
  const box = { id: 'm1', label: 'Box', state: 'connected', machine: { id: 'd1', hostname: 'box.local' }, features: ['parent-at', 'thread-activity'] } as MachineEntry
  expect(mayRunOn('', box)).toBe(true)
  expect(mayRunOn(null, box)).toBe(true)
  expect(mayRunOn('none', box)).toBe(false)
  expect(mayRunOn('workbox, box', box)).toBe(true)
  expect(mayRunOn('box.local', box)).toBe(true)
  expect(mayRunOn('workbox', box)).toBe(false)
  expect(() => laneMachine([box], 'box', 'workbox')).toThrow('Lanes may not run on Box (Settings → Agents & Profiles → Lanes may run on)')
  expect(() => laneMachine([{ ...box, state: 'disconnected' } as MachineEntry], 'box', '')).toThrow("Box is disconnected: lanes can't start there now")
  expect(() => laneMachine([{ ...box, features: [] }], 'box', '')).toThrow('Box runs a Superego too old for lanes (it lacks parent-at, thread-activity): update it there')
  expect(() => laneMachine([box], 'nowhere', '')).toThrow('No machine nowhere here: Box')
  expect(laneMachine([box], 'BOX', '').id).toBe('m1')
  // One that belongs to a thread is no other's.
  expect(() => laneMachine([{ ...box, thread: '7' }], 'box', '')).toThrow('No machine box here; this machine reaches no others')
})

it("tells the lead of a lane there's report once though the tick failed after recording it: on the next, the board saying why it was behind", async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100, failTells: 1 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    say('Noted.'), say('Noted again?'),
  ], [callTool('bash', { command: build.command }), say('Built.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  await t.box!.until(async () => (await boxLanes())[0]?.status.state === 'working', 'the lane working')
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  build.release()
  const [lane] = await boxLanes()
  const report = `"Build" (thread ${lane!.id} on box) finished.\n\nBuilt.`
  // Recorded, then telling it failed: said on the board, and told on a later tick, once.
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, report)) > 0, 'the lead told on a later tick')
  expect(board.seen.some((b) => b.failing?.includes('Telling the lead failed'))).toBe(true)
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted.')) > 0, 'the lead woken')
  await board.until((b) => !b.failing, 'the board caught up')
  await board.stop()
  await t.daemon!.idle(lead.id)
  await ticks(5)
  expect(await told(lead.id, report)).toBe(1)
  expect(await said(lead.id, 'Noted again?')).toBe(0)
}, 30_000)

it('starts a lane there always in a worktree from the mirror, with its landing brief; refuses one without', async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Look around', title: 'Look', machine: 'box', worktree: false }), say('Refused.'),
    callTool('lane_start', { prompt: 'Look around', title: 'Look', machine: 'box' }), say('Started.'),
    say('Noted.'),
  ], [say('Looked.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Look there', { cwd: here, title: 'Lead' })
  await t.daemon!.send(lead.id, 'With a worktree, then')
  const [refused, started] = (await t.daemon!.toolCalls(lead.id)).map((c) => c.result?.text ?? '')
  expect(refused).toContain('A lane on box always works in a worktree there')
  expect(started).toContain(`Its worktree starts from ${await mirror()}`)
  const [lane] = await boxLanes()
  expect((lane!.facts!.worktrees as Worktree).onto).toBe(await mirror())
  expect(await t.box!.transcript(lane!.id)).toContain(`rebase onto \`${await mirror()}\``)
}, 30_000)

it("tells the lead once of a lane archived there with its work not landed, naming its branch, and keeps it; one with nothing to land is let go", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A', machine: 'box' }), say('Started A.'),
    say('Noted A.'),
    say('Noted the archive.'),
    callTool('lane_land', { thread: '2' }), say('Unarchive first.'),
    callTool('lane_list', {}), say('Listed.'),
    callTool('lane_archive', { thread: '2' }), say('Let go.'),
    callTool('lane_start', { prompt: 'Look', title: 'B', machine: 'box' }), say('Started B.'),
    say('Noted B.'), say('Noted.'), say('Noted.'),
  ], [commitIn('a.md'), say('A done.'), say('Looked.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Start A', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
  const [a] = await boxLanes()
  const tree = a!.facts!.worktrees as Worktree
  const key = `${await daemonId(t.box!)}/${a!.id}`

  // Archived there (by the user there, or the board's Archive): the lead told once, with its branch; kept, drawn by its report.
  await t.box!.call('thread.archive', { thread: a!.id })
  const archived = `"A" (thread 2 on box) was archived on box, but its branch ${tree.branch} isn't landed here (1 commit).`
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted the archive.')) > 0, 'the lead told')
  expect(await told(lead.id, archived)).toBe(1)
  expect((await t.daemon!.call<Lane[]>(LANES, { id: lead.id })).find((l) => l.id === key)).toMatchObject({ work: true, merged: false, remote: { archived: true } })
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  expect(board.value.reports.find((r) => r.id === key)).toMatchObject({ branch: tree.branch, work: true, merged: false })
  await board.stop()
  await ticks(5)
  expect(await told(lead.id, archived)).toBe(1)

  // lane_land says what to do; lane_list says how it stands; lane_archive lets it go.
  await t.daemon!.send(lead.id, 'Land A')
  expect(await result(lead.id)).toContain(`"A" (thread 2 on box) is archived on box, its worktree removed: unarchive it on box to land its branch ${tree.branch}`)
  await t.daemon!.send(lead.id, 'List')
  expect(await result(lead.id)).toContain('"A" (thread 2 on box) (id 2, on box): archived there, its work not landed here')
  await t.daemon!.send(lead.id, 'Let it go')
  expect(await result(lead.id)).toBe('Let go of "A" (thread 2 on box): it was archived on box already, and its branch stays there, not landed.')

  // One with nothing to land, archived there: said, without waking the lead, and let go.
  await t.daemon!.send(lead.id, 'Start B')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted B.')) > 0, 'B reported')
  const b = (await boxLanes()).find((l) => l.title === 'B')!
  await t.box!.call('thread.archive', { thread: b.id })
  const let_ = `"B" (thread ${b.id} on box) was archived on box: it's no longer one of your lanes.`
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, let_)) > 0, 'told B was archived')
  expect((await notes(lead.id)).find((n) => n.text.includes(let_))!.wake).toBe(false)
  expect((await t.daemon!.call<Lane[]>(LANES, { id: lead.id })).map((l) => l.id)).toEqual([])
}, 40_000)

it("lands one lane at a time: the board's Land and lane_land at once don't race", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A', machine: 'box' }), say('Started A.'),
    say('Noted A.'), say('Ok.'), say('Ok.'), say('Ok.'),
  ], [commitIn('a.md'), say('A done.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Start A', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
  const [a] = await boxLanes()
  const tip = git((a!.facts!.worktrees as Worktree).path, 'rev-parse', 'HEAD').trim()
  const there = await daemonId(t.box!)
  const [first, second] = await Promise.all([1, 2].map(() => t.daemon!.dispatch<{ landed: boolean; text: string }>('lead.land', { id: lead.id, lane: a!.id, there })))
  expect(first!.text).toMatch(/^Landed "A"/)
  expect(second!.text).toMatch(/^Nothing to land: "A" \(thread 2 on box\)'s .* is already in main\.$/)
  expect(git(here, 'rev-parse', 'HEAD').trim()).toBe(tip)
  expect(git(here, 'for-each-ref', 'refs/superego').trim()).toBe('')
}, 30_000)

it("refuses to land a lane there with uncommitted work, or onto a main checkout on another branch", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A', machine: 'box' }), say('Started A.'),
    say('Noted A.'),
    callTool('lane_land', { thread: '2' }), say('Uncommitted.'),
    callTool('lane_land', { thread: '2' }), say('Off main.'),
  ], [callTool('bash', { command: 'echo a > a.md && echo b > b.md && git add a.md && git -c user.email=t@t -c user.name=t commit -qm a.md' }), say('A done.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Start A', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
  const before = git(here, 'rev-parse', 'HEAD').trim()
  await t.daemon!.send(lead.id, 'Land A')
  expect(await result(lead.id)).toContain('"A" (thread 2 on box) has 1 uncommitted file in its worktree on box, which landing would leave behind: ask it to commit')
  const [a] = await boxLanes()
  const tree = a!.facts!.worktrees as Worktree
  git(tree.path, 'add', 'b.md')
  git(tree.path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'b.md')
  // Its facts say what was uncommitted as its last run ended: a run more, to say it's clean.
  await t.box!.send(a!.id, 'Committed b.md for you')
  git(here, 'checkout', '-q', '-b', 'elsewhere')
  await t.daemon!.send(lead.id, 'Land A')
  expect(await result(lead.id)).toContain('is on branch elsewhere, not main: switch it back to main first')
  expect(git(here, 'rev-parse', 'main').trim()).toBe(before)
}, 30_000)

it('draws a stalled lane there as stalled on the board, told once, and lets it be from there', async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100, stallMs: 300 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    say('Noted.'), say('Noted.'),
  ], [callTool('bash', { command: build.command }), say('Built.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  const [lane] = await boxLanes()
  const key = `${await daemonId(t.box!)}/${lane!.id}`
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await board.until((b) => Boolean(b.stalled[key]), 'stalled on the board')
  await t.daemon!.waitFor(lead.id, async () => (await told(lead.id, 'with no other progress')) > 0, 'told')
  expect(board.value.stalled[key]!.activity).toMatchObject({ tool: 'bash', subject: build.command })
  await t.daemon!.idle(lead.id)
  await ticks(4)
  expect(board.value.stalled[key]).toBeTruthy()
  expect(await told(lead.id, 'with no other progress')).toBe(1)
  // Ignored from the board: off it, and stays off while it makes no progress.
  await t.daemon!.dispatch('lead.quietStall', { id: lead.id, lane: key })
  await board.until((b) => !b.stalled[key], 'its stall let be')
  await ticks(4)
  expect(board.value.stalled[key]).toBeUndefined()
  expect(await told(lead.id, 'with no other progress')).toBe(1)
  build.release()
  await board.until((b) => !b.stalled[key], 'no longer stalled')
  await board.stop()
}, 30_000)

it("starts lanes here, saying so once, when the machine the project names for them is no longer one lanes may run on", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTools({ name: 'lane_start', args: { prompt: 'One', title: 'One' } }, { name: 'lane_start', args: { prompt: 'Two', title: 'Two' } }), say('Started.'),
    say('Noted.'), say('Noted.'), say('Noted.'), say('Noted.'), say('Noted.'),
  ], [])
  const { here } = await project()
  const boxId = (await machineOf(t.daemon!.reached('box'))).machine!.id
  const lead = await t.daemon!.thread(undefined, { cwd: here, title: 'Lead' })
  await t.daemon!.dispatch('project.update', { id: 'remote-lanes', here: { leadLanesMachine: boxId } })
  // Lanes may run on no other machine now: the setting is withdrawn, so it couldn't be changed; it's not used.
  await t.daemon!.dispatch('settings.set', { key: 'lead.laneMachines', value: 'none' })
  await t.daemon!.send(lead.id, 'Start two')
  const [one, two] = (await t.daemon!.toolCalls(lead.id)).map((c) => c.result?.text ?? '')
  expect(one).toMatch(/^Started \[One\]\(thread:\d+\) .* main's lanes were set to run on a machine they may no longer run on \(Project settings → Lanes run on\), so it started here\.$/)
  expect(two).toMatch(/^Started \[Two\]\(thread:\d+\) \(id \d+\)\. 2 of 4 lanes at work\.$/)
  expect(await boxLanes()).toEqual([])
}, 30_000)

it("lets only the user use the board's buttons: not a thread, nor an extension", async () => {
  let api: DaemonApi | undefined
  const meddler: DaemonExtension = { name: 'meddler', setup(superego) { api = superego } }
  await t.upWithBox({ tickMs: 100 }, [], [], [meddler])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  for (const [id, params] of [['lead.clear', {}], ['lead.dismiss', {}], ['lead.land', { lane: '2' }], ['lead.relay', { lane: '2', question: 'q', text: 'a' }]] as const) {
    await expect(api!.dispatch(id, { id: lead.id, ...params }), id).rejects.toThrow(`An extension (meddler) can't`)
  }
  await t.daemon!.dispatch('lead.clear', { id: lead.id })
}, 30_000)

it('releases a refused remote worktree start for the next lane', async () => {
  const { mac } = await t.upWithBox({}, [
    callTool('lane_start', { prompt: 'Bad', title: 'Bad', machine: 'box' }),
    callTool('lane_start', { prompt: 'Good', title: 'Good', machine: 'box' }), say('Noted.'),
  ], 'echo', [], interrupted('refusal'))
  const { here } = await project()
  const lead = await mac.thread('Start both', { cwd: here, title: 'Lead' })
  expect(await mac.transcript(lead.id)).toContain('refs/missing')
  expect(await boxLanes()).toMatchObject([{ title: 'Good' }])
  expect(await mac.call('lead.saved', { id: lead.id })).toMatchObject({ queue: [] })
}, 30_000)

it.each(['remote', 'registration'] as const)('recovers an accepted start after %s failure and keeps its slot across restart', async (cut) => {
  const hold = t.hold('busy')
  const { mac } = await t.upWithBox({}, [
    callTool('lane_start', { prompt: 'First', title: 'Same', machine: 'box' }),
    callTool('lane_start', { prompt: 'Second', title: 'Same', machine: 'box' }), say('Noted.'),
  ], [callTool('bash', { command: hold.command }), say('Done.')], [], interrupted(cut))
  const { here } = await project()
  const lead = await mac.thread('Start both', { cwd: here, title: 'Lead' })
  expect(await mac.transcript(lead.id)).toContain(cut === 'remote' ? 'Reply lost' : 'Registration write failed')
  expect(await mac.call('lead.saved', { id: lead.id })).toMatchObject({ queue: [
    { launching: { id: expect.any(String) } }, { args: { prompt: 'Second' } },
  ] })
  await mac.restart({ model: 'echo' })
  await mac.until(async () => Boolean((await mac.call<{ remote?: object }>('lead.saved', { id: lead.id })).remote), 'first registered')
  const lanes = await boxLanes()
  expect(lanes).toHaveLength(1)
  const saved = await mac.call<{ remote?: object; queue: unknown[] }>('lead.saved', { id: lead.id })
  expect(Object.values(saved.remote ?? {})).toMatchObject([{ thread: lanes[0]!.id }])
  expect(saved.queue).toMatchObject([{ args: { prompt: 'Second' } }])
  await mac.until(async () => (await told(lead.id, `thread ${lanes[0]!.id} on box`)) === 1, 'one registration notice')
  hold.release()
  await mac.until(async () => (await boxLanes()).length === 2, 'second started')
  await mac.until(async () => (await told(lead.id, 'from the queue')) === 1, 'queued reply recovered')
}, 30_000)

it('holds a lost reply while history fails but lets the user release the slot without replay', async () => {
  const { mac } = await t.upWithBox({}, [
    callTool('lane_start', { prompt: 'First', title: 'First', machine: 'box' }),
    callTool('lane_start', { prompt: 'Second', title: 'Second', machine: 'box' }), say('Noted.'),
  ], 'echo', [], interrupted('remote'))
  const { here } = await project()
  const { id } = await mac.thread('Start both', { cwd: here, title: 'Lead' })
  await ticks(5)
  expect(await boxLanes()).toMatchObject([{ title: 'First' }])
  const { queue } = await mac.call<{ queue: { id: string }[] }>('lead.saved', { id })
  expect(queue).toMatchObject([{ launching: { id: expect.any(String) } }, { args: { prompt: 'Second' } }])
  await mac.dispatch('lead.releaseSlot', { id, request: queue[0]!.id })
  await mac.until(async () => (await told(id, 'from the queue')) === 1, 'successor registered')
  expect(await told(id, 'Offline until restart')).toBe(1)
  expect((await boxLanes()).map((l) => l.title).sort()).toEqual(['First', 'Second'])
  expect(await mac.call('lead.saved', { id })).toMatchObject({ queue: [] })
}, 30_000)

it('tells a lane on another machine what stands in the project here, as text in its brief: no numbers, and no record there', async () => {
  const decided = (choice: string, weight: string) => callTool('decide', { choice, instead: 'the other', why: 'Because.', weight })
  await t.upWithBox({ tickMs: 100 }, [
    decided('Pull requests come from the bot', 'notable'), decided('Setup is never copied', 'direction'), say('Noted.'), say('Changing it.'),
    callTool('lane_start', { prompt: 'Fix the dates', title: 'Dates', machine: 'box' }), say('Started.'),
  ], [say('Fixed.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Decide', { cwd: here, title: 'Lead' })
  await t.daemon!.dispatch('decisions.change', { id: 'D1', text: 'pull requests come from me' })
  await t.daemon!.waitFor(lead, async () => (await said(lead.id, 'Changing it.')) > 0, 'told of the change')
  await t.daemon!.idle(lead)
  await t.daemon!.send(lead, 'Go')
  const [lane] = await boxLanes()
  const { entries } = await t.box!.call<{ entries: { kind: string; model?: { content: string | { text?: string }[] }[] }[] }>('thread.history', { thread: lane!.id, before: Number.MAX_SAFE_INTEGER, limit: 200 })
  const { content } = entries.find((e) => e.kind === 'superego.message')!.model![0]!
  const brief = typeof content === 'string' ? content : content.map((b) => b.text).join('\n')
  expect(brief).toContain("- Setup is never copied (instead of the other)\n- Pull requests come from me [the user’s]")
  expect(brief).not.toMatch(/\bD\d/)
  expect(brief.indexOf('Fix the dates')).toBe(0)
  expect(await t.box!.dispatch('decisions.list', {})).toEqual([])
}, 30_000)

it('hands the lead what a lane there says it decided, line by line, to record or pass over: from the whole report, not only its start', async () => {
  const report = `Dates are done.\n\nMore on how.\n\nAnd more.\n\nAnd more still.\n\n**Decided:**\n- Dates are kept in UTC, instead of the user's zone.\n- Old dates aren't migrated, instead of a one-off script.\n\nAll green.`
  await t.upWithBox({ tickMs: 100 }, [callTool('lane_start', { prompt: 'Fix the dates', title: 'Dates', machine: 'box' }), say('Started.'), say('Noted.')], [say(report)])
  const { here } = await project()
  const lead = await t.daemon!.thread('Go', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead, async () => (await said(lead.id, 'Noted.')) > 0, 'the report heard')
  const [lane] = await boxLanes()
  const list = `It decided 2 things, on its own machine's list. It found each worth the user knowing: record each now with decide, from the words here, \`about: ["${lane!.id}"]\`. Pass over one only if it's on record already or plainly too small, and name it in your reply.\n1. Dates are kept in UTC, instead of the user's zone.\n2. Old dates aren't migrated, instead of a one-off script.`
  expect(await told(lead.id, list)).toBe(1)
}, 30_000)

it('reads what a report says was decided, however it writes it, and nothing from one that says none', () => {
  expect(decidedIn('Done.\n\nDecided:\n- One.\n- Two.\n\nTests pass.')).toEqual(['One.', 'Two.'])
  expect(decidedIn('Done.\n## Decided\n\n1. One\n   and more of it\n2) Two\nThen this.')).toEqual(['One and more of it', 'Two'])
  expect(decidedIn('Done. **Decided:** One, instead of two.\n\n- Not this')).toEqual([])
  expect(decidedIn('Decided: One, instead of two.\n\nMore.')).toEqual(['One, instead of two.'])
  for (const none of ['Done.', 'We decided to wait:\n- a', 'Decided:', 'Decided: none.', 'Decided:\n- Nothing', '']) expect(decidedIn(none)).toEqual([])
  expect(decidedIn(`Decided:\n${Array.from({ length: 30 }, (_, i) => `- ${i} ${'x'.repeat(900)}`).join('\n')}`).map((l) => l.length)).toEqual(Array(12).fill(400))
})
