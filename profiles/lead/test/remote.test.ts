// Lead's lanes on another machine, with two real daemons (./harness.ts's `upWithBox`): the lead's ("mac") reaching
// "box", a project checked out on both.
// - lane_start({ machine }): started there for the lead (parentAt), in a worktree from mac's main mirrored there, its
//   brief saying how it lands; the cap is each machine's;
// - the tick: the lead woken once for each report (finished, failed, asking), a machine gone away said once;
// - lane_send, lane_read and lane_list reach it there;
// - lane_land: its branch fetched and main fast-forwarded here, or sent back to rebase; lane_archive cleans up there.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { MachineEntry, ProjectSettingInfo, ThreadInfo, Worktree } from 'superego'
import { callTool, callTools, fail, say } from 'superego/testing'
import { laneMachine, mayRunOn } from '../remote.ts'
import { git, leadTest, ticks } from './harness.ts'

const t = leadTest()
/** How many times `text` is in a thread's transcript, as its JSON has it (quotes and new lines escaped). */
const said = (thread: string, text: string) => t.said(thread, JSON.stringify(text).slice(1, -1))
/** How many of the notices a thread was told (the tick's, waking it) have `text` in them. */
const told = async (thread: string, text: string) => (JSON.parse(await t.daemon!.transcript(thread)) as { kind: string; data?: { text?: string } }[])
  .filter((e) => e.kind === 'superego.note' && e.data?.text?.includes(text)).length

/** What mac's main is called in box's checkout. */
const MIRROR = `${hostname().split('.')[0]!.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')}/main`

/** A bash call committing `file` in the lane's worktree, as a lane does its work. */
const commitIn = (file: string) => callTool('bash', { command: `echo ${file} > ${file} && git add ${file} && git -c user.email=t@t -c user.name=t commit -qm ${file}` })

/** A commit of `file` in `cwd`: its sha. */
function commit(cwd: string, file: string) {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, 'add', file)
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD').trim()
}

/** The project, on mac (its main checkout, where the lead works) and cloned on box; each daemon told it's the project. */
async function project() {
  const here = t.repo()
  mkdirSync(join(here, '.superego'), { recursive: true })
  writeFileSync(join(here, '.superego', 'project.json'), JSON.stringify({ id: 'remote-lanes' }))
  git(here, 'add', '.')
  git(here, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'project')
  const there = join(t.dir('lead-box-'), 'checkout')
  execFileSync('git', ['clone', '-q', here, there])
  await t.daemon!.dispatch('project.create', { path: here })
  await t.box!.dispatch('project.create', { path: there })
  return { here, there }
}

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
  expect(calls[0]!.result!.text).toMatch(new RegExp(`^Started "Dates" \\(thread \\d+ on box\\) \\(id \\d+\\)\\. Its worktree starts from ${MIRROR}, .* 1 of 4 lanes at work on box\\.$`))

  const [lane] = await boxLanes()
  expect(lane!.parentAt).toEqual({ machine: await macId(), thread: lead.id })
  expect(lane!.parent).toBeUndefined()
  expect(lane!.without).toContain('thread-tools')
  const tree = lane!.facts!.worktrees as Worktree
  expect(tree.base).toBe(unpushed)
  expect(existsSync(join(tree.path, 'unpushed.md'))).toBe(true)
  // Its brief says how it lands: onto the mirror, never merging or pushing.
  const brief = await t.box!.transcript(lane!.id)
  expect(brief).toContain(`rebase onto \`${MIRROR}\``)
  expect(brief).toContain('Never merge into main and never push')

  const report = `"Dates" (thread ${lane!.id} on box) finished.\n\nDates fixed.`
  await t.daemon!.until(async () => (await told(lead.id, report)) > 0, 'the lead told it finished')
  await t.daemon!.until(async () => (await said(lead.id, 'Noted.')) > 0, 'the lead woken')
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
  await t.daemon!.until(async () => (await said(lead.id, 'Noted the failure.')) > 0, 'the lead woken by the failure')
  const [breaks] = await boxLanes()
  expect(await told(lead.id, `"Breaks" (thread ${breaks!.id} on box) errored (`)).toBe(1)

  await t.daemon!.send(lead.id, 'Start one that asks')
  await t.daemon!.until(async () => (await said(lead.id, 'Noted the question.')) > 0, 'the lead woken by the question')
  const asks = (await boxLanes()).find((l) => l.title === 'Asks')!
  expect(asks.status.state).toBe('blocked')
  const asked = `"Asks" (thread ${asks.id} on box) is waiting on a question`
  expect(await told(lead.id, asked)).toBe(1)
  await t.daemon!.idle(lead.id)
  await ticks(5)
  expect(await told(lead.id, asked)).toBe(1)
  expect(await told(lead.id, 'errored (')).toBe(1)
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
  await t.daemon!.until(async () => (await told(lead.id, `"Build" (thread ${lane!.id} on box) finished.\n\nBuilt.`)) > 0, 'the lead told at once')
  await t.daemon!.until(async () => (await said(lead.id, 'Noted.')) > 0, 'the lead woken')
}, 30_000)

it('says once that a machine went away, judging none of its lanes meanwhile, and once that it is back', async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100, stallMs: 400 }, [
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
      await t.daemon!.until(async () => (await told(lead.id, away)) > 0, 'told box is away')
      await ticks(8)
    },
  })
  expect(await told(lead.id, away)).toBe(1)
  expect(await told(lead.id, gone)).toBe(1)
  expect(await told(lead.id, 'has made no progress')).toBe(0)
  // Back: said once, and its lane's read again.
  await t.daemon!.until(async () => (await told(lead.id, back)) > 0, 'told box is back')
  await ticks(5)
  expect(await told(lead.id, back)).toBe(1)
  expect(await told(lead.id, again)).toBe(1)
  expect(await told(lead.id, away)).toBe(1)
}, 30_000)

it('reaches a lane there to send it a note, read it and list it, by its id alone', async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    callTool('lane_send', { thread: '2', text: 'Also the docs' }), say('Held.'),
    callTool('lane_read', { thread: '2' }), say('Read.'),
    callTool('lane_list', {}), say('Listed.'),
    say('Noted.'), say('Noted.'),
  ], [callTool('bash', { command: build.command }), say('Built.'), say('Docs too.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  const [lane] = await boxLanes()
  // Its id is one a thread here has too (the lead's own): the lead's lanes are looked at first.
  expect(lane!.id).toBe('2')
  await t.box!.until(async () => (await t.box!.info(lane!.id)).status.state === 'working', 'the lane working')

  await t.daemon!.send(lead.id, 'Tell it about the docs')
  const name = `"Build" (thread 2 on box)`
  const results = async () => (await t.daemon!.toolCalls(lead.id)).map((c) => c.result?.text ?? '')
  expect((await results()).at(-1)).toMatch(new RegExp(`^${name.replace(/[()]/g, '\\$&')} is working \\(last progress .*\\)\\. Held your note`))
  await t.daemon!.send(lead.id, 'Read it')
  const read = (await results()).at(-1)!
  expect(read).toContain(`${name} (id 2): working`)
  expect(read).toContain('Machine: box')
  expect(read).toContain(`In: bash · ${build.command}`)
  expect(read).toContain('Held note (1): Also the docs')
  await t.daemon!.send(lead.id, 'List them')
  expect((await results()).at(-1)).toMatch(/^- "Build" \(thread 2 on box\) \(id 2, on box\): working, .* \[1 note held\]$/)

  // Free again: the note goes, signed as the lead's, and the lane works on it.
  build.release()
  await t.box!.until(async () => (await t.box!.transcript(lane!.id)).includes('Docs too.'), 'the note delivered')
  const transcript = await t.box!.transcript(lane!.id)
  expect(transcript).toContain(JSON.stringify(`From your lead, "Lead" (thread ${lead.id} on ${hostname().split('.')[0]}):\n\nAlso the docs`).slice(1, -1))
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
  await t.daemon!.until(async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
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
  expect(git(there, 'rev-parse', MIRROR).trim()).toBe(tip)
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

it('sends a lane there whose branch main moved past back to rebase onto the mirror, and lands nothing', async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do B', title: 'B', machine: 'box', worktree: true }), say('Started B.'),
    say('Noted B.'),
    callTool('lane_land', { thread: '2' }), say('Sent back.'),
    say('Noted B again.'),
  ], [commitIn('b.md'), say('B done.'), say('Rebased.')])
  const { here, there } = await project()
  const lead = await t.daemon!.thread('Start B', { cwd: here, title: 'Lead' })
  await t.daemon!.until(async () => (await said(lead.id, 'Noted B.')) > 0, 'B reported')
  const [b] = await boxLanes()
  const tree = b!.facts!.worktrees as Worktree
  // Main moves on here after B left it.
  const moved = commit(here, 'moved.md')
  await t.daemon!.send(lead.id, 'Land B')
  expect(await result(lead.id)).toBe(`Not landed: main (${moved.slice(0, 8)}) has moved past where "B" (thread 2 on box)'s ${tree.branch} left it. ` +
    `Sent it back to rebase onto ${MIRROR}; land it again once it reports.`)
  expect(git(here, 'rev-parse', 'HEAD').trim()).toBe(moved)
  expect(git(here, 'for-each-ref', 'refs/superego').trim()).toBe('')
  // The mirror there is main as it is now, for the lane to rebase onto; it's told so, and works on it.
  expect(git(there, 'rev-parse', MIRROR).trim()).toBe(moved)
  await t.box!.until(async () => (await t.box!.transcript(b!.id)).includes('Rebased.'), 'B told to rebase')
  expect(await t.box!.transcript(b!.id)).toContain(`Rebase ${tree.branch} onto \`${MIRROR}\` (just updated), run the checks again, commit, and report.`)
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
  expect(first).toMatch(/^Started "One" \(thread \d+ on box\) \(id \d+\)\. 1 of 1 lanes at work on box\.$/)
  expect(second).toMatch(/^Queued as queued-\w+: 1 of 1 lanes at work on box\./)
  expect(third).toMatch(/^Queued as queued-\w+: 1 of 1 lanes at work\./)

  // One done: Two starts there; the lane here still holds this machine's slot.
  one.release()
  await t.daemon!.until(async () => (await told(lead.id, 'Started "Two" (thread ')) > 0, 'Two started from the queue')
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
    title: "Lead's lanes run on", machine: true, schema: { anyOf: [{ const: boxId, title: 'box' }] },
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

it('lets lanes run on the machines Settings → Lead → Lanes may run on names: every one when empty, none for none', () => {
  const box = { id: 'm1', label: 'Box', state: 'connected', machine: { id: 'd1', hostname: 'box.local' }, features: ['parent-at', 'thread-activity'] } as MachineEntry
  expect(mayRunOn('', box)).toBe(true)
  expect(mayRunOn(null, box)).toBe(true)
  expect(mayRunOn('none', box)).toBe(false)
  expect(mayRunOn('workbox, box', box)).toBe(true)
  expect(mayRunOn('box.local', box)).toBe(true)
  expect(mayRunOn('workbox', box)).toBe(false)
  expect(() => laneMachine([box], 'box', 'workbox')).toThrow('Lanes may not run on Box (Settings → Lead → Lanes may run on)')
  expect(() => laneMachine([{ ...box, state: 'disconnected' } as MachineEntry], 'box', '')).toThrow("Box is disconnected: lanes can't start there now")
  expect(() => laneMachine([{ ...box, features: [] }], 'box', '')).toThrow('Box runs a Superego too old for lanes (it lacks parent-at, thread-activity): update it there')
  expect(() => laneMachine([box], 'nowhere', '')).toThrow('No machine nowhere here: Box')
  expect(laneMachine([box], 'BOX', '').id).toBe('m1')
})
