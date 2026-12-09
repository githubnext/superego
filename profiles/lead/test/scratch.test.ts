// Landing's scratch rebase (land.ts's `rebased`): in Lead's folder in the daemon's data folder (`scratchIn`), not the OS
// temp folder; nothing left there or registered once done; and what a daemon stopped mid-land left (its folder, git's
// registration of it) cleared as the next daemon half starts (`clearStaleScratch`) and lands (pruned). And a land that
// rebased but couldn't say its branch merged says so in `problem`, for the board's row, as well as in its text.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { DaemonApi, ThreadInfo } from 'superego'
import { clearStaleScratch, lander, rebased, scratchIn, type LaneAt } from '../land.ts'

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
const made: string[] = []
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const fresh = (prefix: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); made.push(dir); return dir }
const commit = (cwd: string, file: string) => {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, 'add', file)
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD')
}
const worktrees = (repo: string) => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))

it("rebases in Lead's own folder, and leaves nothing there or registered", async () => {
  const repo = fresh('lead-scratch-repo-')
  git(repo, 'init', '-q', '-b', 'main')
  const base = commit(repo, 'a.md')
  git(repo, 'checkout', '-q', '-b', 'lane')
  const tip = commit(repo, 'lane.md')
  git(repo, 'checkout', '-q', 'main')
  const head = commit(repo, 'main.md')
  const dir = fresh('lead-dir-')
  const root = scratchIn(dir)
  expect(root).toBe(join(dir, 'scratch'))

  // Seen while it's there: in root, and registered with the repository.
  const during: string[][] = []
  const watching = setInterval(() => { if (existsSync(root)) during.push(readdirSync(root)) }, 1)
  const result = await rebased(repo, head, tip, root).finally(() => clearInterval(watching))
  expect('commit' in result && git(repo, 'log', '--format=%s', `${base}..${result.commit}`).split('\n')).toEqual(['lane.md', 'main.md'])
  expect(readdirSync(root)).toEqual([])
  expect(worktrees(repo)).toEqual([repo])
  expect(during.flat().every((name) => name.startsWith(`${process.pid}-`))).toBe(true)
})

it("clears what a daemon stopped mid-land left: its folder as the daemon half starts, git's record of it as the next land prunes", async () => {
  const repo = fresh('lead-scratch-repo-')
  git(repo, 'init', '-q', '-b', 'main')
  const head = commit(repo, 'a.md')
  const root = scratchIn(fresh('lead-dir-'))
  // An earlier daemon's scratch worktree (another pid), still registered; and one of this process's, at work.
  const stale = join(root, '1-abc', 'rebase')
  mkdirSync(join(root, '1-abc'), { recursive: true })
  git(repo, 'worktree', 'add', '--detach', '-q', stale, head)
  const ours = join(root, `${process.pid}-xyz`)
  mkdirSync(ours)
  await clearStaleScratch(root)
  expect(readdirSync(root)).toEqual([`${process.pid}-xyz`])
  expect(worktrees(repo)).toContain(stale)
  // The next land prunes the registration whose folder is gone.
  await rebased(repo, head, head, root)
  expect(worktrees(repo)).toEqual([repo])
  // None at all yet: nothing to clear.
  await expect(clearStaleScratch(join(root, 'none'))).resolves.toBeUndefined()
})

it("lands a rebased lane whose branch can't be said merged, saying so in problem for the board's row", async () => {
  const repo = fresh('lead-scratch-repo-')
  git(repo, 'init', '-q', '-b', 'main')
  commit(repo, 'a.md')
  const lanePath = join(fresh('lead-lane-'), 'tree')
  git(repo, 'worktree', 'add', '-q', '-b', 'lane', lanePath)
  commit(lanePath, 'lane.md')
  commit(repo, 'main.md')
  const lane = { id: 'l1', title: 'Lane', status: { state: 'done' }, facts: { worktrees: { root: repo, path: lanePath } } } as unknown as ThreadInfo
  const superego = {
    dir: fresh('lead-dir-'),
    threads: { get: async () => ({ id: 'lead', project: { root: repo } }) },
    call: async () => ({ branch: 'lane', path: lanePath, ahead: 1, merged: false }),
    dispatch: async () => { throw new Error('the worktrees extension is off') },
  } as unknown as DaemonApi
  const at: LaneAt = { key: 'l1', lane, name: 'Lane', send: async () => {} }
  const land = lander({ superego, laneNow: async () => at, mirror: async () => { throw new Error('no mirror here') }, poke: () => {}, proof: async () => undefined })
  const landed = await land('lead', 'l1', undefined, { anyway: true })
  const problem = "Saying its branch merged failed, so archiving it keeps the branch: the worktrees extension is off"
  expect(landed).toMatchObject({ landed: true, main: 'main', problem })
  expect(landed.text.endsWith(` ${problem}`)).toBe(true)
  expect(git(repo, 'log', '--format=%s', 'main')).toBe('lane.md\nmain.md\na.md')
})
