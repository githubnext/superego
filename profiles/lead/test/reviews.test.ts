// Lanes landing through reviews, in a real daemon (./harness.ts) with stand-ins for the github and reforge extensions:
// their facts on threads, as each keeps them, set by the test, and the detail each answers for a merged review. A lane's
// own branch's review is bound to it and drawn on the board; a review its lead only follows isn't; its merge into main,
// confirmed, lands it (squash too, newer work kept in view); open, approved or closed never does; lane_land and Land in
// the lane give way to it; it stays landed archived. And the push rule as it reaches the lead's prompt.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { DaemonApi, DaemonExtension, Json, Project, ThreadInfo, ThreadState, Worktree, WorktreeStatus } from 'superego'
import { callTool, say } from 'superego/testing'
import { BOARD, LANDING, PUSH_REMOTE, type Board, type Landed, type LaneReview } from '../shared.ts'
import { change, pr } from './review-fixtures.ts'
import { daemonId, git, leadTest, linkedProject } from './harness.ts'

const t = leadTest()

/**
 * A forge's stand-in: an extension named as the real one, whose facts on a thread are what the test sets, and whose
 * detail of a review (`github.pr`, `reforge.change`) answers what the test says it merged into.
 */
function forge(name: 'github' | 'reforge') {
  let kept!: ThreadState<Json>
  let api!: DaemonApi
  const merges = new Map<string, { base: string; head: string }>()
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
          return { pr: { ...(m ? { base: m.base, head: m.head } : {}) }, threads: [] }
        })
      } else {
        superego.method('reforge.change', async (params) => {
          const { repo, number } = params as { repo: string; number: number }
          asked.push(`${repo}#${number}`)
          const m = merges.get(`${repo}#${number}`)
          return { change: { ...(m ? { base: m.base, headRevision: m.head } : {}) }, threads: [] }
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
    merged(key: string, base: string, head: string) { merges.set(key, { base, head }) },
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

it('tells the lead the push rule as it stands: off, on (where it points), a changed remote, and revoked', async () => {
  await t.up({ tickMs: 60_000 }, [say('One.'), say('Two.'), say('Three.'), say('Four.')])
  const root = t.repo()
  git(root, 'remote', 'add', 'origin', 'git@github.com:acme/app.git')
  git(root, 'remote', 'add', 'fork', 'git@github.com:me/app.git')
  const project = await t.daemon!.dispatch<Project>('project.create', { path: root })
  const lead = await t.daemon!.thread('Hi', { cwd: root, title: 'Lead' })
  const prompt = async () => {
    const transcript = await t.daemon!.transcript(lead.id)
    return transcript.slice(transcript.lastIndexOf('Pushing:'))
  }
  expect(await prompt()).toContain('Pushing: no standing permission')
  const set = (remote: string | null) => t.daemon!.dispatch('project.update', { id: project.id, settings: { [PUSH_REMOTE]: remote } })

  await set('origin')
  await t.daemon!.send(lead.id, 'Again')
  expect(await prompt()).toContain("push your lanes' review branches to `origin` (git@github.com:acme/app.git)")

  await set('fork')
  await t.daemon!.send(lead.id, 'Again')
  const changed = await prompt()
  expect(changed).toContain('to `fork` (git@github.com:me/app.git)')
  expect(changed).not.toContain('acme/app.git')

  await set(null)
  await t.daemon!.send(lead.id, 'Again')
  expect(await prompt()).toContain('Pushing: no standing permission')
}, 40_000)
