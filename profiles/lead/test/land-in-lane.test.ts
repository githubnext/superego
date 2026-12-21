// Land in a lane's own thread: above its composer while it's done with committed work its lead hasn't landed, a line
// and Land, which lands it on its lead's machine as lane_land does (`lead.land`, `on: 'lane'`), the lead told. A lane
// here and one on another machine (taken over by the user there too); another lead's thread can't land it.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo, Worktree } from 'superego'
import { callTool, say } from 'superego/testing'
import { LANDING, type LaneLanding } from '../shared.ts'
import { daemonId, git, leadTest } from './harness.ts'

const t = leadTest()
/** How many times `text` is in a thread's transcript, as its JSON has it (quotes and new lines escaped). */
const said = (thread: string, text: string) => t.said(thread, JSON.stringify(text).slice(1, -1))

const commit = (cwd: string, file: string) => {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, 'add', file)
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD').trim()
}

/**
 * What's above a lane's composer, on its machine, in the window showing its lead: once the window lists the lane (it
 * may not yet, just mounted on a busy machine).
 */
async function above(thread: string, machine = 'local') {
  await t.window!.waitForThread(thread, machine)
  return t.window!.render({ slot: 'composer.above', machine, thread })
}

it("offers Land in a lane's own thread here once it's done with work to land, lands it, and says where", async () => {
  await t.up({ tickMs: 100 }, 'echo')
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const start = (title: string) => t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title, prompt: `Do ${title}`, options: { worktrees: true } })
  const fix = await start('Fix')
  await t.daemon!.idle(fix.id)
  const tree = fix.facts!.worktrees as Worktree
  await t.showBoard(lead)

  // Done, but nothing committed: nothing to land, nothing offered.
  const drawn = await above(fix.id)
  await t.window!.until(() => t.window!.calls.some((c) => c.method === LANDING), 'asked how it stands')
  await t.window!.settle()
  expect(drawn.find('.lead-land')).toBeNull()

  // Committed, and done again: offered, with how much.
  const tip = commit(tree.path, 'fix.md')
  await t.daemon!.send(fix.id, 'Committed')
  await t.daemon!.idle(fix.id)
  await t.window!.until(() => drawn.text().includes(`Ready to land: 1 commit on ${tree.branch}`), 'Land offered', 10_000)

  // Left something uncommitted: refused, saying why, nothing moved.
  writeFileSync(join(tree.path, 'forgot.md'), 'forgot\n')
  const main = git(root, 'rev-parse', 'HEAD').trim()
  await drawn.click('Land')
  await t.window!.until(() => drawn.text().includes('has uncommitted changes in its worktree (`forgot.md`)'), 'refused, why said', 10_000)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(main)
  execFileSync('rm', [join(tree.path, 'forgot.md')])

  // Landed: main here at its tip, the button gone, where it landed said; the lead told once.
  await drawn.click('Land')
  await t.window!.until(() => drawn.text().includes(`Landed on main (${tip.slice(0, 8)})`), 'landed, said', 10_000)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(tip)
  expect(drawn.find('.lead-land__land')).toBeNull()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `In the lane's own thread, the user pressed Land: Landed [Fix](thread:${fix.id})`)) > 0, 'the lead told')
  await t.daemon!.idle(lead.id)
  // Once: the message, and the lead's echo of it.
  expect(await said(lead.id, "In the lane's own thread, the user pressed Land: Landed")).toBe(2)
  // As it stands, asked again: landed.
  expect(await t.daemon!.call<LaneLanding | null>(LANDING, { id: lead.id, lane: fix.id })).toMatchObject({ merged: true, main: 'main', tip })
}, 30_000)

it("says above Land where a lane's proof falls short, which lane_land would refuse, and Land lands it all the same", async () => {
  // The lane edits a file through bash and commits it, and runs no check.
  await t.up({ tickMs: 100 }, [callTool('bash', { command: 'echo fix > fix.ts && git add -A && git -c user.email=t@t -c user.name=t commit -qm fix' }), say('Fixed.')])
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix', prompt: 'Fix it', options: { worktrees: true } })
  await t.daemon!.idle(fix.id)
  const tree = fix.facts!.worktrees as Worktree
  await t.showBoard(lead)
  const drawn = await above(fix.id)
  await t.window!.until(() => drawn.text().includes('Its proof falls short: it edited files and ran no checks.'), 'its shortfall shown', 10_000)
  expect(drawn.find('.lead-land.is-short')).not.toBeNull()
  expect(await t.daemon!.call<LaneLanding | null>(LANDING, { id: lead.id, lane: fix.id })).toMatchObject({ ahead: 1, short: ['it edited files and ran no checks'] })
  // The user's Land: theirs to weigh, having seen it.
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()
  await drawn.click('Land')
  await t.window!.until(() => drawn.text().includes(`Landed on main (${tip.slice(0, 8)})`), 'landed', 10_000)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(tip)
}, 30_000)

it("sends a lane here back to rebase when its branch conflicts with main, saying so in its thread while it does", async () => {
  // The lane's rebase and the lead's hearing of it each hold in a bash call until let go: the lane works meanwhile.
  const holds = [t.hold('one'), t.hold('two')]
  await t.up({ tickMs: 100 }, [say('Ready'), ...holds.map((h) => callTool('bash', { command: h.command })), say('Ok.'), say('Ok.')])
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const more = await t.parent.start({ parent: lead.id, cwd: root, title: 'More', prompt: 'Start', options: { worktrees: true } })
  await t.daemon!.idle(more.id)
  const tree = more.facts!.worktrees as Worktree
  // Both change a.txt: the rebase here conflicts.
  const change = (cwd: string, text: string) => {
    writeFileSync(join(cwd, 'a.txt'), text)
    git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', text.trim())
    return git(cwd, 'rev-parse', 'HEAD').trim()
  }
  change(tree.path, 'lane\n')
  const moved = change(root, 'main\n')
  await t.showBoard(lead)
  const drawn = await above(more.id)
  await t.window!.until(() => drawn.text().includes('Ready to land'), 'Land offered', 10_000)
  await drawn.click('Land')
  await t.window!.until(() => drawn.text().includes('Conflicts with main: rebasing first'), 'sent back, said', 10_000)
  expect(drawn.find('.lead-land__land')).toBeNull()
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(moved)
  expect(await said(more.id, 'conflicts in `a.txt`. Rebase it onto `main` yourself')).toBeGreaterThan(0)
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, "In the lane's own thread, the user pressed Land: Not landed: [More]")) > 0, 'the lead told')
  for (const h of holds) h.release()
  await t.daemon!.idle(more.id)
  // Done again, not rebased: offered again.
  await t.window!.until(() => drawn.text().includes('Ready to land'), 'Land offered again', 10_000)
}, 30_000)

it("lands only a lead's own lane, for the user: another lead's thread can't, nor a thread that isn't a lane", async () => {
  await t.up({ tickMs: 100 }, 'echo')
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const other = await t.daemon!.thread(undefined, { cwd: root, title: 'Other lead' })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix', options: { worktrees: true } })
  const tree = fix.facts!.worktrees as Worktree
  commit(tree.path, 'fix.md')
  const main = git(root, 'rev-parse', 'HEAD').trim()

  await expect(t.daemon!.dispatch('lead.land', { id: other.id, lane: fix.id, on: 'lane' })).rejects.toMatchObject({ kind: 'not_found' })
  expect(await t.daemon!.call(LANDING, { id: other.id, lane: fix.id })).toBeNull()
  // A thread that isn't anyone's lane, or the lead itself.
  await expect(t.daemon!.dispatch('lead.land', { id: lead.id, lane: other.id, on: 'lane' })).rejects.toMatchObject({ kind: 'not_found' })
  // Not a lead's thread at all.
  await expect(t.daemon!.dispatch('lead.land', { id: fix.id, lane: fix.id, on: 'lane' })).rejects.toMatchObject({ kind: 'not_found' })
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(main)
  expect(await t.daemon!.call<LaneLanding | null>(LANDING, { id: lead.id, lane: fix.id })).toMatchObject({ ahead: 1, merged: false, branch: tree.branch })
  // A child of a thread that's no lead's (Ego's, a plain thread's): nothing to land, not a failure to say in it.
  const plain = await t.daemon!.call<ThreadInfo>('thread.start', { cwd: root, title: 'Plain', noProfile: true })
  const child = await t.daemon!.call<ThreadInfo>('thread.start', { parent: plain.id, cwd: root, title: 'Child' })
  expect(await t.daemon!.call(LANDING, { id: plain.id, lane: child.id })).toBeNull()
  expect(await t.daemon!.call(LANDING, { id: 'nope', lane: child.id })).toBeNull()
}, 20_000)

it("refuses to send a lane nothing from the board, saying so", async () => {
  await t.up({ tickMs: 100 }, 'echo')
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix' })
  for (const text of ['', '   \n\t']) {
    await expect(t.daemon!.dispatch('lead.sendBack', { id: lead.id, lane: fix.id, text, flag: 'proof' })).rejects.toThrow(/Nothing to send the lane|minLength|at least/i)
  }
  await expect(t.daemon!.dispatch('lead.sendBack', { id: lead.id, lane: fix.id, text: '  ', flag: 'proof' })).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('Nothing to send the lane: write what it should do') })
}, 20_000)

it("offers Land in a lane's own thread on another machine, taken over by the user there, and lands it on its lead's", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A', machine: 'box', worktree: true }), say('Started A.'),
    say('Noted A.'), say('Ok.'), say('Ok.'), say('Ok.'), say('Ok.'),
  ], [
    callTool('bash', { command: 'echo a > a.md && git add a.md && git -c user.email=t@t -c user.name=t commit -qm a.md' }),
    say('A done.'), say('Sure.'),
  ])
  const here = t.repo()
  mkdirSync(join(here, '.superego'), { recursive: true })
  writeFileSync(join(here, '.superego', 'project.json'), JSON.stringify({ id: 'land-in-lane' }))
  git(here, 'add', '.')
  git(here, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'project')
  const there = join(t.dir('lead-box-'), 'checkout')
  execFileSync('git', ['clone', '-q', here, there])
  await t.daemon!.dispatch('project.create', { path: here })
  await t.box!.dispatch('project.create', { path: there })

  const lead = await t.daemon!.thread('Start A', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
  const [a] = (await t.box!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
  const tree = a!.facts!.worktrees as Worktree
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()

  // The user takes it over there: no longer reported, but still its lead's to land.
  await t.box!.send(a!.id, 'Thanks')
  await t.box!.idle(a!.id)
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, "is the user's now")) > 0, 'the lead told it was taken over')

  await t.showBoard(lead)
  const drawn = await above(a!.id, 'box')
  await t.window!.until(() => drawn.text().includes(`Ready to land: 1 commit on ${tree.branch}`), 'Land offered there', 10_000)
  await drawn.click('Land')
  await t.window!.until(() => drawn.text().includes(`Landed on main (${tip.slice(0, 8)})`), 'landed, said', 10_000)
  expect(git(here, 'rev-parse', 'HEAD').trim()).toBe(tip)
  expect(drawn.find('.lead-land__land')).toBeNull()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `In the lane's own thread, the user pressed Land: Landed "A" (thread ${a!.id} on box)`)) > 0, 'the lead told')
  // Landed as it stands there too: main mirrored again, its branch in it.
  expect(await t.daemon!.call<LaneLanding | null>(LANDING, { id: lead.id, lane: a!.id, there: await daemonId(t.box!) })).toMatchObject({ merged: true })
}, 40_000)
