// Exercise the real gh argument boundary without a sign-in or network access.
import { expect, it } from 'vitest'
import { browse, inspect, log } from '../src/activity-gh.ts'
import type { Gh } from '../src/gh.ts'

const signal = new AbortController().signal
const root = 'https://git.example.org/owner/project'
const url = `${root}/actions/runs/42`
const sha = 'a'.repeat(40), other = 'b'.repeat(40)
const mergedAt = '2026-05-01T10:00:00Z'
const run = { created_at: mergedAt, id: 42, name: 'CI', run_number: 3, run_attempt: 2, head_sha: sha, event: 'push', head_branch: 'trunk', conclusion: 'success' }
const issue = { number: 1, state: 'OPEN', title: 'Request', comments: { totalCount: 1, nodes: [{ author: null, body: 'Hello', createdAt: 'today' }] }, labels: { nodes: [{ name: 'bug' }] }, assignees: { nodes: [] } }
const deployment = { createdAt: mergedAt, databaseId: 73, commitOid: sha, environment: 'test', latestStatus: { state: 'SUCCESS' } }
function fake(answer: (path: string) => unknown) {
  const calls: string[] = []
  const gh: Gh = async (args, opts) => {
    expect(opts?.signal).toBe(signal)
    if (args[0] === 'repo') {
      expect(opts?.cwd).toBe('/project')
      expect(args).toEqual(['repo', 'view', '--json', 'url'])
      return { code: 0, stdout: JSON.stringify({ url: root }), stderr: '' }
    }
    expect(args.slice(0, 4)).toEqual(['api', '-i', '--hostname', 'git.example.org'])
    const path = args.at(-1)!
    calls.push(path)
    const data = answer(path)
    if (!data) return { code: 1, stdout: '', stderr: 'gh: forbidden' }
    const graph = args[4] === 'graphql'
    if (graph) expect(path).toMatch(/^query=query \{ repository\(owner:"owner", name:"project"\)/)
    else expect(path).toMatch(/^repos\/owner\/project\//)
    const body = typeof data === 'string' ? data : JSON.stringify(graph ? { data: { repository: data } } : data)
    return { code: 0, stdout: `HTTP/2 200 OK\r\n\r\n${body}`, stderr: '' }
  }
  return { gh, calls }
}

it('resolves cwd and browses one page per kind without status fan-out', async () => {
  const { gh, calls } = fake(path => path.includes('issues(') ? { issues: { nodes: [issue] } }
    : path.includes('pullRequests(') ? { pullRequests: { nodes: [issue] } }
    : path.includes('deployments(') ? { deployments: { nodes: [deployment] } } : { workflow_runs: [run] })
  for (const kind of ['issue', 'pr', 'run', 'deployment'] as const) {
    expect(await browse(gh, '/project', kind, signal)).toMatchObject({ repo: 'owner/project', items: [{ kind }] })
  }
  expect(calls).toHaveLength(4)
})

it('reads issue details and asks only for the last comment metadata in a poll', async () => {
  const { gh, calls } = fake(() => ({ issue }))
  expect(await inspect(gh, `${root}/issues/1`, signal)).toMatchObject({ labels: ['bug'], comments: [{ author: 'ghost', body: 'Hello' }] })
  await inspect(gh, `${root}/issues/1`, signal, true)
  expect(calls[1]).toContain('last:1')
  expect(calls[1]).not.toContain('body')
})

it('pins jobs to the attempt and skips them on polls; no automatic logs', async () => {
  const { gh, calls } = fake(path => path.includes('/attempts/2/jobs') ? { jobs: [{ id: 9, steps: [{ number: 1, conclusion: 'failure' }] }] } : run)
  expect(await inspect(gh, url, signal, true)).not.toHaveProperty('jobs')
  expect(await inspect(gh, url, signal)).toMatchObject({ item: { attempt: 2 }, jobs: [{ id: 9, steps: [{ tone: 'fail' }] }] })
  expect(calls).toHaveLength(3)
})

it('verifies log ownership and bounds the returned tail', async () => {
  const { gh, calls } = fake(path => path.endsWith('/logs') ? 'x'.repeat(150_000) + 'end' : { id: 9, run_id: 42, run_attempt: 2 })
  await expect(log(gh, url, 9, 1, signal)).rejects.toThrow(/match/)
  await expect(log(gh, `${url}1`, 9, 2, signal)).rejects.toThrow(/match/)
  const { text } = await log(gh, url, 9, 2, signal)
  expect(text.length).toBeLessThanOrEqual(100_000)
  expect(text.endsWith('end')).toBe(true)
  expect(calls.filter(c => c.endsWith('/logs'))).toHaveLength(1)
})

it('distinguishes latest deployment status from serving evidence', async () => {
  const { gh } = fake(path => path.includes('statuses') ? [{ state: 'success' }, { state: 'pending' }] : { id: 73, sha, environment: 'test' })
  expect(await inspect(gh, `${root}/deployments/73`, signal)).toMatchObject({ item: { state: 'success' }, comments: [{ body: 'pending' }, { body: 'success' }], evidence: expect.stringContaining('unknown') })
})

const pull = `${root}/pull/1`
const merged = { pullRequest: { ...issue, mergedAt, state: 'MERGED', baseRefName: 'trunk', mergeCommit: { oid: sha } } }
it('matches merge push by SHA and branch, not schedules or a downstream default branch tip', async () => {
  const stack = { ...run, event: 'workflow_run', name: 'Stack', id: 80, conclusion: 'failure' }
  const { gh, calls } = fake(path => {
    if (path.includes('closingIssues')) return { pullRequest: { closingIssuesReferences: { nodes: [{ ...issue, url: `${root}/issues/1` }] } } }
    if (path.includes('mergeCommit')) return merged
    if (path.includes('deployments')) return { object: { deployments: { nodes: [deployment, { ...deployment, commitOid: other }] } } }
    if (path.includes(`head_sha=${sha}`)) return { workflow_runs: [run, { ...run, event: 'schedule' }, { ...run, head_sha: other }, { ...run, head_branch: 'other' }, stack] }
    if (path.includes('event=workflow_run')) return { workflow_runs: [stack, { ...stack, id: 81, head_sha: other, display_title: `Deploy source_sha=${sha}` }, { ...stack, id: 82, head_sha: other }] }
  })
  const detail = await inspect(gh, pull, signal)
  expect(detail.mergedAt).toBe(mergedAt)
  expect(calls[0]).toContain('mergedAt')
  expect(calls.some(c => c.includes('commitOid createdAt'))).toBe(true)
  expect(detail.warning).toBeUndefined()
  expect(detail.related?.[0]?.kind).toBe('issue')
  expect(detail.delivery?.map(i => i.id)).toEqual([42, 80, 81, 73])
  expect(detail.delivery?.[1]?.subtitle).toContain('unconfirmed')
  expect(detail.evidence).toContain('Serving revision unknown')
  calls.length = 0
  expect((await inspect(gh, pull, signal, true)).delivery?.map(i => i.id)).toEqual([42, 81, 73])
  expect(calls).toHaveLength(4)
})

it('keeps primary reads on partial failure but does not invent evidence or use a test merge', async () => {
  const { gh } = fake(path => path.includes('mergeCommit') ? merged : undefined)
  expect(await inspect(gh, pull, signal)).toMatchObject({ delivery: [], warning: expect.stringContaining('forbidden'), evidence: expect.stringContaining('unknown') })
  const open = fake(() => ({ pullRequest: { ...merged.pullRequest, state: 'OPEN' } }))
  expect(await inspect(open.gh, pull, signal, true)).not.toHaveProperty('mergeSha')
  expect(open.calls).toHaveLength(1)
  await expect(inspect(gh, url, signal)).rejects.toThrow('forbidden')
})

it('rejects malformed hosts, paths and numbers before gh', async () => {
  const { gh, calls } = fake(() => undefined)
  for (const bad of ['https://x@y/a/b/issues/1', 'https://-x/a/b/issues/1', 'https://host/a/../pull/1', `${url}?oops`, `${url}0000000000000000`]) {
    await expect(inspect(gh, bad, signal)).rejects.toThrow('Invalid')
  }
  await expect(log(gh, url, -1, 2, signal)).rejects.toThrow('Invalid')
  expect(calls).toEqual([])
})

it('handles gh versions which refuse ANSI in piped logs and returns plain text', async () => {
  const gh: Gh = async args => {
    if (args.includes('--allow-escape-sequences')) return { code: 0, stderr: '', stdout: '\x1b[31mfailed\x1b[0m' }
    if (args.at(-1)?.endsWith('/logs')) return { code: 1, stderr: 'pass --allow-escape-sequences', stdout: '' }
    return { code: 0, stderr: '', stdout: JSON.stringify({ id: 9, run_id: 42, run_attempt: 2 }) }
  }
  expect(await log(gh, url, 9, 2, signal)).toEqual({ text: 'failed' })
})

const description = `serving_sha=${sha} traffic=25%`
it('attributes reports only to the matching deployment, not other environments or successful runs', async () => {
  const nodes = [deployment, { ...deployment, databaseId: 74, environment: 'canary', latestStatus: { state: 'SUCCESS', description } },
    { ...deployment, databaseId: 75, environment: 'production', commitOid: other, latestStatus: { state: 'SUCCESS', description } }]
  const { gh, calls } = fake(path => path.includes('mergeCommit') ? merged : path.includes('deployments')
    ? { object: { deployments: { nodes } } } : { workflow_runs: [{ ...run, display_title: description }] })
  const { evidence } = await inspect(gh, pull, signal, true)
  expect(calls.some(path => path.includes('latestStatus{state createdAt description}'))).toBe(true)
  expect(evidence).toContain(`#73 of ${sha} to "test". Serving revision unknown`)
  expect(evidence).toContain(`#74 of ${sha} to "canary". That status reported 25% traffic`)
  expect(evidence).toContain('not independently verified or necessarily current')
  expect(evidence).not.toContain('production')
})

it.each([0, 100])('reports explicit %i%% traffic from the latest REST status', async percent => {
  const { gh } = fake(path => path.includes('statuses') ? [{ state: 'success', description: `serving_sha=${sha} traffic=${percent}%` }]
    : { id: 73, sha, environment: 'test' })
  expect((await inspect(gh, `${root}/deployments/73`, signal)).evidence).toContain(`reported ${percent}% traffic`)
})

it.each([description.replace(sha, other), description.replace(sha, 'aaaaaaa'), description.replace('25', '101'),
  description.replace('25', '2.5'), `job ${description}`, `${description} extra`, `${description} ${description}`])('rejects malformed or unrelated status: %s', async text => {
  const { gh } = fake(path => path.includes('statuses') ? [{ state: 'success', description: text }, { state: 'success', description }]
    : { id: 73, sha, environment: 'test', description })
  expect((await inspect(gh, `${root}/deployments/73`, signal)).evidence).toContain('Serving revision unknown')
})

it('does not promote a stale success or a pending traffic report', async () => {
  const { gh } = fake(path => path.includes('statuses') ? [{ state: 'pending', description }, { state: 'success', description }]
    : { id: 73, sha, environment: 'test' })
  expect((await inspect(gh, `${root}/deployments/73`, signal)).evidence).toBe('Successful deployment unknown. Serving revision unknown.')
})

it.each([false, true])('excludes previews even with later success and traffic reports (brief=%s)', async brief => {
  const times = ['2026-05-01T09:59:59Z', undefined, 'invalid']
  const nodes = times.map(createdAt => ({ ...deployment, createdAt, latestStatus: { state: 'SUCCESS', createdAt: mergedAt, description } }))
  nodes.push({ ...nodes[0]!, createdAt: mergedAt, commitOid: sha.slice(0, 7) })
  const runs = times.flatMap(created_at => [{ ...run, created_at }, { ...run, created_at, event: 'workflow_run', display_title: `source_sha=${sha}` }])
  const { gh } = fake(path => path.includes('mergeCommit') ? merged : path.includes('deployments') ? { object: { deployments: { nodes } } }
    : path.includes('closingIssues') ? { pullRequest: { closingIssuesReferences: { nodes: [] } } } : { workflow_runs: runs })
  const detail = await inspect(gh, pull, signal, brief)
  expect(detail.warning).toBeUndefined()
  expect(detail.delivery).toEqual([])
  expect(detail.evidence).toContain('Successful deployment unknown')
  expect(detail.evidence).not.toContain('25%')
})

it.each([null, 'invalid'])('skips delivery without a known merge time (%s)', async mergedAt => {
  const { gh, calls } = fake(() => ({ pullRequest: { ...merged.pullRequest, mergedAt } }))
  const detail = await inspect(gh, pull, signal, true)
  expect(detail.mergedAt).toBeUndefined()
  expect(detail.evidence).toContain('Delivery unknown')
  expect(calls).toHaveLength(1)
})
