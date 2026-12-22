// A stand-in for `gh` on a PATH of its own, for tests: fake-gh.cjs, answering from a JSON file the test writes (who's
// signed in, the pull requests GitHub has, each branch's, whether it's rate-limited), and logging each call it gets.
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** What the fake GitHub holds. `prs`: GraphQL pull request nodes by `owner/repo#number`. */
export type FakeGitHub = {
  login?: string | null
  /** Hosts it's signed in to besides github.com (GitHub Enterprise's). */
  hosts?: string[]
  prs?: Record<string, Record<string, unknown>>
  /** Each branch's pull requests: a URL (opened now), or one opened at `createdAt` (ISO). */
  branches?: Record<string, (string | { url: string; createdAt: string })[]>
  /** Every API call fails with a rate limit until this time (seconds since the epoch). */
  rateLimitedUntil?: number
  /** Every API call fails with this. */
  failing?: string
  /** Every `gh pr list` fails with this. */
  listFailing?: string
  /**
   * Pull requests' files changed, by `owner/repo#number`, at commit `head`: listed, or so many made up (`made`: a line
   * each in most, with a lockfile, a generated file and a huge one among them). A file without a `patch`: GitHub left it out.
   * GitHub lists the first 3000 (`listsAll`: its GraphQL list all of them, its files API still the first 3000).
   */
  files?: Record<string, { head: string; files?: FakeFile[]; made?: { count: number; lines: number }; listsAll?: boolean }>
  /** Repositories' .gitattributes, by `owner/repo`. */
  attributes?: Record<string, string>
  /** What's left of the rate limit, as each answer says. */
  remaining?: number
  /** Every listing of files, or every fetch of patches, fails with this. */
  filesFailing?: string
  patchesFailing?: string
}

export type FakeFile = { path: string; additions: number; deletions: number; status?: 'added' | 'removed' | 'modified' | 'renamed'; previous?: string; patch?: string }

/** A fake gh in `dir/bin`: `env()` is an environment with only it on PATH; `set` changes what GitHub holds; `calls` what it was asked. */
export async function fakeGh(dir: string, world: FakeGitHub = { login: 'octocat' }) {
  const bin = join(dir, 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(join(dir, 'github.json'), JSON.stringify(world))
  await writeFile(join(bin, 'gh'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(import.meta.dirname, 'fake-gh.cjs'))} ${JSON.stringify(dir)} "$@"\n`)
  await chmod(join(bin, 'gh'), 0o755)
  return {
    bin,
    env: (): NodeJS.ProcessEnv => ({ ...process.env, PATH: bin }),
    async set(next: FakeGitHub) { await writeFile(join(dir, 'github.json'), JSON.stringify(next)) },
    async calls(): Promise<{ args: string[]; cwd: string; prompt?: string }[]> {
      return (await readFile(join(dir, 'calls.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l))
    },
  }
}

/** A pull request as GitHub's GraphQL gives it (the fields the poller asks for), open with checks passing unless changed. */
export function prNode(owner: string, repo: string, number: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number, title: `Pull request ${number}`, url: `https://github.com/${owner}/${repo}/pull/${number}`, state: 'OPEN', isDraft: false,
    mergeable: 'MERGEABLE', reviewDecision: 'REVIEW_REQUIRED', headRefName: 'feature', baseRefName: 'main', headRefOid: 'a1f3c9e0000000000000000000000000000000ff',
    author: { login: 'octocat' }, latestReviews: { nodes: [] }, reviewThreads: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-01-01T10:00:00Z', completedAt: '2026-01-01T10:04:41Z', detailsUrl: `https://github.com/${owner}/${repo}/actions/runs/11/job/1` },
    ] } } } }] },
    ...more,
  }
}

/** A failing check run, as the rollup lists it. */
export const failedCheck = (owner: string, repo: string, name: string, run: number) => ({
  __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2026-01-01T10:00:00Z', completedAt: '2026-01-01T10:07:55Z',
  detailsUrl: `https://github.com/${owner}/${repo}/actions/runs/${run}/job/2`,
})
