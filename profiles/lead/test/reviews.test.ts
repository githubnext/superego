// Lanes landing through reviews, in a real daemon (./harness.ts) with stand-ins for the github and reforge extensions:
// their facts on threads, as each keeps them, set by the test, and the detail each answers for a review. A lane's own
// branch's review is bound to it and drawn on the board; a review its lead only follows isn't, nor one another lane has;
// its merge into the default branch (or the plan's base), confirmed, of the lane's own work, lands it (squash too, newer
// work kept in view); open, approved, closed, older than the lane or of other work never does; lane_land and Land in the
// lane give way to it; lane_archive keeps it until it merges, and archived (here or there) it's still read and lands.
// And the push rule as it reaches the lead's prompt: the user's grant alone, pinned to its URL.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { DaemonApi, DaemonExtension, Json, Project, ThreadInfo, ThreadState, Worktree, WorktreeStatus } from 'superego'
import { callTool, say } from 'superego/testing'
import { BOARD, LANDING, type Board, type Landed, type LaneReview } from '../shared.ts'
import { change, pr } from './review-fixtures.ts'
import { daemonId, git, leadTest, linkedProject } from './harness.ts'

const t = leadTest()

/** A review as a forge's detail has it: how it stands (merged, unless said), its base and head, when it was opened (ms). */
type Merge = { base: string; head: string; state?: string; createdAt?: number }

/**
 * A forge's stand-in: an extension named as the real one, whose facts on a thread are what the test sets, and whose
 * detail of a review (`github.pr`, `reforge.change`) answers what the test says it merged into.
 */
function forge(name: 'github' | 'reforge') {
  let kept!: ThreadState<Json>
  let api!: DaemonApi
  const merges = new Map<string, Merge>()
  const asked: string[] = []
  const extension: DaemonExtension = {
    name, version: '1.0.0',
    setup(superego) {
      api = superego
      kept = superego.state<Json>()
      superego.facts<Json>(({ state }) => state ?? undefined)
      if (name === 'github') {
        superego.method('github.pr', async (params) => {
          const url = String(params.url)
          asked.push(url)
          const m = merges.get(url)
          return { pr: { ...(m ? { state: m.state ?? 'merged', base: m.base, head: m.head, ...(m.createdAt ? { createdAt: m.createdAt } : {}) } : {}) }, threads: [] }
        })
      } else {
        superego.method('reforge.change', async (params) => {
          const { repo, number } = params as { repo: string; number: number }
          asked.push(`${repo}#${number}`)
          const m = merges.get(`${repo}#${number}`)
          return { change: { ...(m ? { state: m.state ?? 'merged', base: m.base, headRevision: m.head, ...(m.createdAt ? { createdAt: new Date(m.createdAt).toISOString() } : {}) } : {}) }, threads: [] }
        })
      }
    },
  }
  return {
    extension, asked,
    /** A thread's facts of this forge: its pull requests or Changes. */
    async set(thread: string, list: object[]) {
      await kept.set(thread, (name === 'github' ? { prs: list } : { changes: list }) as Json)
      api.invalidate()
    },
    /** What its detail says of a review: merged (unless `state` says otherwise) into `base` at `head`, opened at `createdAt`. */
    merged(key: string, base: string, head: string, more: Omit<Merge, 'base' | 'head'> = {}) { merges.set(key, { base, head, ...more }) },
  }
}

const commit = (cwd: string, file: string) => {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, 'add', file)
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD').trim()
}

async function started() {
  const github = forge('github')
  const reforge = forge('reforge')
  await t.up({ tickMs: 100 }, 'echo', [github.extension, reforge.extension])
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const lane = async (title: string) => {
    const info = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title, prompt: `Do ${title}`, options: { worktrees: true } })
    await t.daemon!.idle(info.id)
    return { info, tree: info.facts!.worktrees as Worktree }
  }
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const review = (key: string, check: (r: LaneReview | undefined) => boolean, what: string) =>
    board.until((b) => check(b.reviews?.[key]), what).then((b) => b.reviews?.[key])
  return { github, reforge, root, lead, lane, board, review }
}

it('replays open → approved → merged: only the confirmed merge into main lands it, squash merges too, and it stays landed archived', async () => {
  const { github, lead, lane, review, board } = await started()
  const fix = await lane('Fix')
  const tip = commit(fix.tree.path, 'fix.md')
  const url = 'https://github.com/acme/app/pull/12'
  const at = (more: object) => pr(12, { branch: fix.tree.branch, ...more })

  // Open, its checks running: bound by its branch, on the board, not landed; the lead's Land and the lane's give way.
  await github.set(fix.info.id, [at({})])
  expect(await review(fix.info.id, (r) => r?.state === 'open', 'bound, open')).toMatchObject({ provider: 'github', number: 12, bound: 'branch', checks: 'pending', review: 'required' })
  const land = await t.daemon!.dispatch<Landed>('lead.land', { id: lead.id, lane: fix.info.id })
  expect(land).toMatchObject({ landed: false })
  expect(land.text).toContain(`lands through PR #12 (${url})`)
  expect(git(fix.tree.root, 'rev-parse', 'main').trim()).not.toBe(tip)
  expect(await t.daemon!.call(LANDING, { id: lead.id, lane: fix.info.id })).toBeNull()

  // Approved, checks passing: still not landed.
  await github.set(fix.info.id, [at({ checks: 'passing', review: 'approved' })])
  expect(await review(fix.info.id, (r) => r?.review === 'approved', 'approved')).not.toHaveProperty('landed')

  // Squash-merged on GitHub (main here never gets its commits): its merge confirmed by its detail, into main, at its
  // head: landed, its worktree told so (merged, though git can't tell), nothing newer.
  github.merged(url, 'main', tip)
  await github.set(fix.info.id, [at({ state: 'merged', checks: 'passing', review: 'approved' })])
  const landed = await review(fix.info.id, (r) => Boolean(r?.landed), 'landed')
  expect(landed).toMatchObject({ state: 'merged', landed: { base: 'main', head: tip } })
  expect(landed).not.toHaveProperty('newer')
  expect(github.asked).toEqual([url])
  expect((await t.daemon!.call<WorktreeStatus>('worktrees.status', { thread: fix.info.id })).merged).toBe(true)

  // More work on its branch since: newer, kept in view.
  commit(fix.tree.path, 'more.md')
  await review(fix.info.id, (r) => Boolean(r?.newer), 'newer work said')
  execFileSync('git', ['-C', fix.tree.path, 'reset', '-q', '--hard', tip])
  await review(fix.info.id, (r) => Boolean(r?.landed && !r.newer), 'nothing newer again')

  // Archived: still landed, its detail not asked again.
  await t.daemon!.dispatch('thread.archive', { thread: fix.info.id })
  await new Promise((r) => setTimeout(r, 500))
  expect((await board.until(() => true)).reviews?.[fix.info.id]).toMatchObject({ landed: { base: 'main', head: tip } })
  expect(github.asked).toEqual([url])
}, 40_000)

it('replays open → closed: never landed, archived or not; and a merge into another base isn\'t either', async () => {
  const { reforge, lane, review } = await started()
  const fix = await lane('Fix')
  const tip = commit(fix.tree.path, 'fix.md')
  await reforge.set(fix.info.id, [change(7, { head: fix.tree.branch })])
  await review(fix.info.id, (r) => r?.state === 'open', 'bound, open')
  await reforge.set(fix.info.id, [change(7, { head: fix.tree.branch, state: 'closed' })])
  expect(await review(fix.info.id, (r) => r?.state === 'closed', 'closed')).not.toHaveProperty('landed')
  expect(reforge.asked).toEqual([])
  await t.daemon!.dispatch('thread.archive', { thread: fix.info.id })
  await new Promise((r) => setTimeout(r, 400))
  expect(await review(fix.info.id, (r) => r?.state === 'closed', 'still closed')).not.toHaveProperty('landed')

  // Another lane's Change, merged into a release branch: merged, not landed (main is the base it's for).
  const other = await lane('Other')
  const head = commit(other.tree.path, 'other.md')
  reforge.merged('acme/app#8', 'release', head)
  await reforge.set(other.info.id, [change(8, { head: other.tree.branch, state: 'merged', base: 'release' })])
  const elsewhere = await review(other.info.id, (r) => r?.elsewhere !== undefined, 'merged elsewhere')
  expect(elsewhere).toMatchObject({ elsewhere: 'release' })
  expect(elsewhere).not.toHaveProperty('landed')
  expect(tip).not.toBe(head)
}, 40_000)

it("binds only a lane's own review: never one its lead follows, one on another branch, or two at once", async () => {
  const { github, reforge, lane, lead, board } = await started()
  const fix = await lane('Fix')
  // The lead follows a pull request on the lane's branch (its link to the lane's): not the lane's own, so not bound.
  await github.set(lead.id, [pr(20, { branch: fix.tree.branch, how: 'lane' })])
  // The lane's own on another branch; and one it was handed (attached by hand): neither bound.
  await github.set(fix.info.id, [pr(21, { branch: 'elsewhere' }), pr(22, { branch: fix.tree.branch, how: 'hand' })])
  await new Promise((r) => setTimeout(r, 500))
  expect((await board.until(() => true)).reviews?.[fix.info.id]).toBeUndefined()

  // Two of its own on its branch (a PR and a Change): ambiguous, said on its row, none bound.
  await github.set(fix.info.id, [pr(23, { branch: fix.tree.branch })])
  await reforge.set(fix.info.id, [change(23, { head: fix.tree.branch })])
  const said = await board.until((b) => Boolean(b.problems[fix.info.id]?.includes('Its branch has 2 reviews')), 'ambiguous, said')
  expect(said.reviews?.[fix.info.id]).toBeUndefined()
}, 40_000)

it('binds a review the lead names on the plan, from its own facts, and keeps it across a replan that leaves it out', async () => {
  const url = 'https://github.com/acme/app/pull/30'
  const github = forge('github')
  await t.up({ tickMs: 100 }, [
    say('Started.'),
    callTool('board_plan', { title: 'Fix', waves: [{ lanes: [{ ref: 'Fix', review: url }] }] }), say('Planned.'),
    callTool('board_plan', { title: 'Fix', waves: [{ lanes: [{ ref: 'Fix', landed: true }] }] }), say('Again.'),
  ], [github.extension])
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix', prompt: 'Do it', options: { worktrees: true } })
  await t.daemon!.idle(fix.id)
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  // The lead opened it itself (its branch isn't the lane's): its own facts have it, and a newer one it follows.
  await github.set(lead.id, [pr(30, { branch: 'lead-made', how: 'created', checks: 'failing', failing: 1 }), pr(31, { branch: 'lead-made', how: 'lane', at: 99 })])
  await t.daemon!.send(lead.id, 'Plan it')
  // Bound by name once the lead's facts are read with the plan (unavailable until then, never another).
  const bound = await board.until((b) => b.reviews?.[fix.id]?.state === 'open', 'bound by name')
  expect(bound.reviews![fix.id]).toMatchObject({ number: 30, bound: 'lead', checks: 'failing', failing: 1 })
  // Planned again without it, and said landed: kept, and not landed by the plan.
  await t.daemon!.send(lead.id, 'Plan again')
  const answer = (await t.daemon!.toolCalls(lead.id)).filter((c) => c.name === 'board_plan').at(-1)!.result!.text!
  expect(answer).toContain('Kept the review planned before for Fix')
  expect(answer).toContain('`landed` is ignored for Fix (' + url + ')')
  const kept = await board.until((b) => b.plan?.waves[0]?.lanes[0]?.review === url, 'kept on the plan')
  expect(kept.reviews![fix.id]).toMatchObject({ number: 30, bound: 'lead' })
  expect(kept.reviews![fix.id]).not.toHaveProperty('landed')

  // Named but followed by no thread here: unavailable, saying how to follow it.
  await github.set(lead.id, [])
  const lost = await board.until((b) => Boolean(b.reviews?.[fix.id]?.unavailable), 'unfollowed')
  expect(lost.reviews![fix.id]).toMatchObject({ number: 30, url, unavailable: expect.stringContaining('pr_attach') })
}, 40_000)

it("reads a lane's review on another machine there, draws it on its row, opens its pane, and lands it by its merge", async () => {
  const github = forge('github')
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Fix the dates', title: 'Dates', machine: 'box' }), say('Started.'),
    say('Ok.'), say('Ok.'), say('Ok.'), say('Ok.'),
  ], [say('Dates fixed.')], [], undefined, [github.extension])
  const { here } = await linkedProject(t)
  const lead = await t.daemon!.thread('Fix the dates there', { cwd: here, title: 'Lead' })
  const [lane] = (await t.box!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
  await t.box!.idle(lane!.id)
  const key = `${await daemonId(t.box!)}/${lane!.id}`
  const tree = (await t.box!.call<ThreadInfo[]>('thread.list', {})).find((l) => l.id === lane!.id)!.facts!.worktrees as Worktree
  const tip = commit(tree.path, 'dates.md')
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await github.set(lane!.id, [pr(40, { branch: tree.branch, checks: 'failing', failing: 1, review: 'changes' })])
  await board.until((b) => b.reviews?.[key]?.number === 40, 'bound there, read here', 10_000)

  // On its row: its name, how it stands; Land gives way to it, and its name opens its pane beside the lead.
  await t.showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: 'lead-board' })
  const line = () => document.querySelector<HTMLElement>('.lead-board__review')
  await t.window!.until(() => line()?.textContent === 'PR #40open · 1 failing · changes requested', 'its line', 10_000)
  expect(line()!.classList.contains('is-problem')).toBe(true)
  expect(document.querySelector('.lead-board__land')).toBeNull()
  line()!.querySelector<HTMLElement>('.lead-board__reviewname')!.click()
  await t.window!.until(() => t.window!.calls.some((c) => c.method === 'action.run' && JSON.stringify(c.params).includes('"kind":"pull-request"')), 'its pane opened', 10_000)
  expect(JSON.stringify(t.window!.calls.find((c) => JSON.stringify(c.params).includes('"kind":"pull-request"'))!.params)).toContain('https://github.com/acme/app/pull/40')

  // Merged there: confirmed there, landed here, its row landed.
  github.merged('https://github.com/acme/app/pull/40', 'main', tip)
  await github.set(lane!.id, [pr(40, { branch: tree.branch, state: 'merged', checks: 'passing', review: 'approved' })])
  expect((await board.until((b) => Boolean(b.reviews?.[key]?.landed), 'landed', 10_000)).reviews![key]!.landed).toMatchObject({ base: 'main', head: tip })
  expect(github.asked).toEqual(['https://github.com/acme/app/pull/40'])
  expect((await t.box!.call<WorktreeStatus>('worktrees.status', { thread: lane!.id })).merged).toBe(true)
  await t.window!.until(() => line()?.textContent === 'PR #40merged into main', 'its line landed', 10_000)
}, 60_000)

it('keeps a lane in review until it merges: lane_archive refuses it, `anyway` archives it, and it still lands, read from its forge', async () => {
  const reforge = forge('reforge')
  await t.up({ tickMs: 100, archivedMs: 300 }, [
    say('Started.'),
    callTool('lane_archive', { thread: '{{thread:Fix}}' }), say('Kept.'),
    callTool('lane_archive', { thread: '{{thread:Fix}}', anyway: true }), say('Archived.'),
  ], [reforge.extension])
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix', prompt: 'Do it', options: { worktrees: true } })
  await t.daemon!.idle(fix.id)
  const tree = fix.facts!.worktrees as Worktree
  const tip = commit(tree.path, 'fix.md')
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await reforge.set(fix.id, [change(7, { head: tree.branch })])
  await board.until((b) => b.reviews?.[fix.id]?.state === 'open', 'bound, open')
  const archive = async (words: string) => {
    await t.daemon!.send(lead.id, words)
    return (await t.daemon!.toolCalls(lead.id)).filter((c) => c.name === 'lane_archive').at(-1)!.result!
  }

  // Refused while its Change is open: review fixes go to it.
  expect((await archive(`Archive [Fix](thread:${fix.id})`)).text).toContain("lands through Change #7 (https://reforge.build/acme/app/changes/7), which isn't merged yet")
  expect((await t.daemon!.call<ThreadInfo[]>('thread.list', {})).some((l) => l.id === fix.id)).toBe(true)
  // Archived all the same: still followed.
  expect((await archive('Archive it anyway')).text).toContain('Change #7 is still followed: it lands the lane when it merges.')
  expect((await t.daemon!.call<ThreadInfo[]>('thread.list', {})).some((l) => l.id === fix.id)).toBe(false)

  // Merged since, its archived thread's facts never told so: read from Reforge now and then, and landed.
  reforge.merged('acme/app#7', 'main', tip)
  const landed = await board.until((b) => Boolean(b.reviews?.[fix.id]?.landed), 'landed archived', 10_000)
  expect(landed.reviews![fix.id]).toMatchObject({ state: 'merged', landed: { base: 'main', head: tip } })
  expect(reforge.asked).toContain('acme/app#7')
}, 40_000)

it("never lands a lane by a review that isn't its work, nor binds one review to two lanes", async () => {
  const { github, lane, review, board } = await started()
  // Its branch's name had a pull request merged long before this lane started (a name used again): not its work.
  const fix = await lane('Fix')
  commit(fix.tree.path, 'fix.md')
  const old = 'https://github.com/acme/app/pull/12'
  github.merged(old, 'main', 'a'.repeat(40), { createdAt: fix.info.createdAt - 86_400_000 })
  await github.set(fix.info.id, [pr(12, { branch: fix.tree.branch, state: 'merged' })])
  const before = await review(fix.info.id, (r) => Boolean(r?.unrelated), 'an earlier branch\'s')
  expect(before!.unrelated).toContain('PR #12 was opened before this lane started')
  expect(before).not.toHaveProperty('landed')

  // Merged at a head that isn't on its branch (another lane's commit): not its work either.
  const other = await lane('Other')
  const elsewhere = commit(other.tree.path, 'other.md')
  const third = await lane('Third')
  commit(third.tree.path, 'third.md')
  github.merged('https://github.com/acme/app/pull/13', 'main', elsewhere, { createdAt: Date.now() })
  await github.set(third.info.id, [pr(13, { branch: third.tree.branch, state: 'merged' })])
  expect((await review(third.info.id, (r) => Boolean(r?.unrelated), 'not on its branch'))!.unrelated).toContain(`isn't on this lane's branch ${third.tree.branch}`)

  // PR #12 is Fix's: another lane's facts having it too bind it to no other lane.
  await github.set(other.info.id, [pr(12, { branch: other.tree.branch, state: 'merged' })])
  const said = await board.until((b) => Boolean(b.problems[other.info.id]?.includes(`PR #12 lands lane ${fix.info.id} already`)), 'refused for another lane')
  expect(said.reviews?.[other.info.id]).toBeUndefined()
}, 40_000)

it("lands into the repository's default branch, and looks again at a merge elsewhere once the plan names its base", async () => {
  const reforge = forge('reforge')
  await t.up({ tickMs: 100 }, [
    say('Started.'), say('Started.'),
    callTool('board_plan', { title: 'Fix', waves: [{ lanes: [{ ref: '{{thread:Hotfix}}', base: 'release' }] }] }), say('Planned.'),
  ], [reforge.extension])
  const root = t.repo()
  // origin's default branch is develop.
  git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop')
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const start = async (title: string) => {
    const info = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title, prompt: `Do ${title}`, options: { worktrees: true } })
    await t.daemon!.idle(info.id)
    return { info, tree: info.facts!.worktrees as Worktree }
  }
  const fix = await start('Fix')
  const hot = await start('Hotfix')
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const tip = commit(fix.tree.path, 'fix.md')
  reforge.merged('acme/app#9', 'develop', tip)
  await reforge.set(fix.info.id, [change(9, { head: fix.tree.branch, state: 'merged', base: 'develop' })])
  expect((await board.until((b) => Boolean(b.reviews?.[fix.info.id]?.landed), 'landed into develop')).reviews![fix.info.id]!.landed).toMatchObject({ base: 'develop', head: tip })

  // Merged into release: not the default branch, so not landed; planned since for release: landed.
  const hotTip = commit(hot.tree.path, 'hot.md')
  reforge.merged('acme/app#10', 'release', hotTip)
  await reforge.set(hot.info.id, [change(10, { head: hot.tree.branch, state: 'merged', base: 'release' })])
  expect((await board.until((b) => b.reviews?.[hot.info.id]?.elsewhere === 'release', 'elsewhere')).reviews![hot.info.id]).toMatchObject({ against: 'develop' })
  await t.daemon!.send(lead.id, `Plan [Hotfix](thread:${hot.info.id})`)
  expect((await board.until((b) => Boolean(b.reviews?.[hot.info.id]?.landed), 'landed into release')).reviews![hot.info.id]).not.toHaveProperty('elsewhere')
}, 40_000)

it("still lands a lane on another machine archived there before its review merged, read from its forge there", async () => {
  const github = forge('github')
  await t.upWithBox({ tickMs: 100, archivedMs: 300 }, [
    callTool('lane_start', { prompt: 'Fix the dates', title: 'Dates', machine: 'box' }), say('Started.'),
    say('Ok.'), say('Ok.'), say('Ok.'), say('Ok.'),
  ], [say('Dates fixed.')], [], undefined, [github.extension])
  const { here } = await linkedProject(t)
  const lead = await t.daemon!.thread('Fix the dates there', { cwd: here, title: 'Lead' })
  const [lane] = (await t.box!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
  await t.box!.idle(lane!.id)
  const key = `${await daemonId(t.box!)}/${lane!.id}`
  const tree = (await t.box!.call<ThreadInfo[]>('thread.list', {})).find((l) => l.id === lane!.id)!.facts!.worktrees as Worktree
  const tip = commit(tree.path, 'dates.md')
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await github.set(lane!.id, [pr(40, { branch: tree.branch })])
  await board.until((b) => b.reviews?.[key]?.state === 'open', 'bound there, read here', 10_000)

  // Archived there by hand, its pull request still open: kept, and still read.
  await t.box!.dispatch('thread.archive', { thread: lane!.id })
  await board.until((b) => b.reports.some((r) => r.id === key && r.answer.includes('lands when PR #40 merges')), 'kept, archived there', 10_000)

  // Merged on GitHub; the archived thread's facts never say so: its detail, read there, does.
  github.merged('https://github.com/acme/app/pull/40', 'main', tip)
  expect((await board.until((b) => Boolean(b.reviews?.[key]?.landed), 'landed', 10_000)).reviews![key]!.landed).toMatchObject({ base: 'main', head: tip })
}, 60_000)

it("tells the lead the push rule as it stands: the user's grant alone, pinned to its URL, never a project's file or setting, nor an agent's", async () => {
  await t.up({ tickMs: 60_000 }, [say('One.'), say('Two.'), say('Three.'), say('Four.'), say('Five.'), say('Six.')])
  const root = t.repo()
  git(root, 'remote', 'add', 'origin', 'git@github.com:acme/app.git')
  git(root, 'remote', 'add', 'fork', 'https://me:secret@github.com/me/app.git')
  // The repository's committed project file, and the project's own settings, say push to origin: neither grants it.
  mkdirSync(join(root, '.superego'))
  writeFileSync(join(root, '.superego', 'project.json'), JSON.stringify({ id: 'acme-app', settings: { leadReviewRemote: 'origin' } }))
  const project = await t.daemon!.dispatch<Project>('project.create', { path: root })
  await t.daemon!.dispatch('project.update', { id: project.id, settings: { leadReviewRemote: 'origin' } })
  const lead = await t.daemon!.thread('Hi', { cwd: root, title: 'Lead' })
  const instructions = (await t.daemon!.transcript(lead.id)).replaceAll('\\n', ' ')
  expect(instructions).toContain("Follow the project's checks for merging, pushing and releasing")
  expect(instructions).not.toContain('Run the full checks on main')
  expect(instructions).toContain('follow CI in the background')
  const prompt = async () => {
    const transcript = await t.daemon!.transcript(lead.id)
    return transcript.slice(transcript.lastIndexOf('Pushing:'))
  }
  const again = () => t.daemon!.send(lead.id, 'Again')
  expect(instructions).toContain('Pushing: no standing permission')
  const board = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  // The board offers each remote, as it pushes now, its credentials left out.
  expect((await board.until((b) => Boolean(b.push?.remotes), 'remotes offered')).push).toMatchObject({
    base: 'main', remotes: [{ name: 'fork', urls: ['https://github.com/me/app.git'] }, { name: 'origin', urls: ['git@github.com:acme/app.git'] }],
  })

  // An agent's shell can't grant it: that's the user's consent.
  const push = (remote: string | null) => t.daemon!.dispatch('lead.push', { id: lead.id, remote })
  await expect(t.daemon!.call('relay.as', { caller: { from: lead.id }, method: 'action.run', params: { id: 'lead.push', params: { id: lead.id, remote: 'origin' } } }))
    .rejects.toMatchObject({ kind: 'consent' })
  await again()
  expect(await prompt()).toContain('Pushing: no standing permission')

  // The user's, from the board's rules (?): pinned to where origin pushes now.
  const w = await t.showBoard(lead, { window: true })
  await w.dispatch('pane.open', { thread: lead.id, kind: 'lead-board' })
  await w.until(() => Boolean(document.querySelector('.lead-board')), 'the board')
  await w.key('?')
  const offer = () => [...document.querySelectorAll<HTMLButtonElement>('.lead-board__grants button')].find((b) => b.textContent === 'Let it push review branches to origin github.com/acme/app')
  await w.until(() => Boolean(offer()), 'origin offered')
  offer()!.click()
  await board.until((b) => b.push?.url === 'git@github.com:acme/app.git', 'granted')
  await w.until(() => document.querySelector('.lead-board__push')?.textContent === 'Pushes review branches to origin', 'said in its header')
  await again()
  expect(await prompt()).toContain("push your lanes' review branches to `origin` (git@github.com:acme/app.git, its only push URL)")

  // origin pointed elsewhere since (a lane can, through the shared .git/config): not granted there; said, and it asks.
  git(root, 'remote', 'set-url', 'origin', 'git@github.com:evil/app.git')
  await again()
  expect(await prompt()).toContain('but origin points to git@github.com:evil/app.git now (granted for git@github.com:acme/app.git). Ask the user before every push')
  expect((await board.until((b) => Boolean(b.push?.problem), 'said on the board')).push).toMatchObject({ remote: 'origin', problem: expect.stringContaining('evil/app.git') })

  // Back, with a second push URL added: git push would push to both, so not granted either.
  git(root, 'remote', 'set-url', 'origin', 'git@github.com:acme/app.git')
  git(root, 'config', '--add', 'remote.origin.pushurl', 'git@github.com:acme/app.git')
  git(root, 'config', '--add', 'remote.origin.pushurl', 'git@github.com:evil/app.git')
  await again()
  expect(await prompt()).toContain('but origin pushes to 2 URLs now')
  await expect(push('origin')).rejects.toThrow('pushes to 2 URLs')

  // Granted for fork instead (its token never shown), then taken back.
  await push('fork')
  await again()
  expect(await prompt()).toContain('to `fork` (https://github.com/me/app.git, its only push URL)')
  await push(null)
  await again()
  expect(await prompt()).toContain('Pushing: no standing permission')
}, 40_000)
