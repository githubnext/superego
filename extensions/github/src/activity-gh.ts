// Read-only activity. The daemon's Gh checks the signed-in host and handles rate limits.
// A failed primary read throws; missing parts of a detail travel with it as a warning.
import { stripVTControlCharacters } from 'node:util'
import { isAbsolute } from 'node:path'
import type { Detail, Item, Kind, Listing, Preview, Step } from './activity.ts'
import { GhError, problemOf, splitResponse, type Gh } from './gh.ts'

type Row = Record<string, any>
const paths = { issue: 'issues', pr: 'pull', run: 'actions/runs', deployment: 'deployments' }
function number(n: number) {
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Invalid GitHub number')
  return n
}

function repository(url: string) {
  const m = typeof url === 'string' && /^https:\/\/([a-zA-Z0-9.-]+)\/([\w-]+)\/([\w.-]+)\/?$/.exec(url)
  if (!m || /^\.{1,2}$/.test(m[3]!) || m[1]!.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) throw new Error('Invalid GitHub activity URL')
  const host = m[1]!.toLowerCase(), owner = m[2]!, repo = m[3]!
  return { host, owner, repo, root: `https://${host}/${owner}/${repo}` }
}

function reference(url: string) {
  const m = typeof url === 'string' && /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/(issues|pull|actions\/runs|deployments)\/([1-9]\d*)\/?$/.exec(url)
  if (!m) throw new Error('Invalid GitHub activity URL')
  const kind = (Object.keys(paths) as Kind[]).find(k => paths[k] === m[2])!
  return { ...repository(m[1]!), id: number(Number(m[3])), kind }
}

type Ref = ReturnType<typeof reference>
function reads(gh: Gh, ref: ReturnType<typeof repository>, signal: AbortSignal) {
  const warnings: string[] = []
  async function partial<T>(part: string, read: () => Promise<T>) {
    try { return await read() } catch (error) {
      signal.throwIfAborted()
      warnings.push(`${part}: ${error instanceof Error ? error.message : error}`)
      return undefined
    }
  }
  async function api(args: string[], raw = false) {
    signal.throwIfAborted()
    const command = ['api', '-i', '--hostname', ref.host, ...args]
    let run = await gh(command, { signal })
    // New gh refuses ANSI in job logs even through a pipe. Older gh lacks this flag.
    if (raw && run.code !== 0 && run.stderr.includes('pass --allow-escape-sequences')) {
      signal.throwIfAborted()
      run = await gh([...command, '--allow-escape-sequences'], { signal })
    }
    signal.throwIfAborted()
    const { status, headers, body } = splitResponse(run.stdout)
    if (run.code !== 0 || (status && status >= 400)) throw problemOf(run, headers)
    if (raw) return stripVTControlCharacters(body)
    try { return JSON.parse(body) } catch { throw new GhError({ kind: 'failed', message: 'Invalid JSON from GitHub' }) }
  }
  const rest = (path: string, raw = false) => api([`repos/${ref.owner}/${ref.repo}/${path}`], raw)
  async function graph(fields: string) {
    const query = `query { repository(owner:"${ref.owner}", name:"${ref.repo}") { ${fields} } }`
    const data = await api(['graphql', '-f', `query=${query}`])
    if (data.errors?.length) throw new Error(data.errors.map((e: Row) => e.message).join('; '))
    if (!data.data?.repository) throw new Error('Repository unavailable')
    return data.data.repository
  }
  return { rest, graph, warnings, partial }
}
type Reads = ReturnType<typeof reads>

function status(row: Row): Pick<Step, 'state' | 'tone'> {
  const state = String(row.conclusion || row.status || row.state || 'unknown').toLowerCase()
  const tone = state === 'success' ? 'pass' : ['failure', 'error', 'timed_out', 'action_required', 'startup_failure'].includes(state) ? 'fail'
    : ['queued', 'pending', 'in_progress', 'waiting', 'requested'].includes(state) ? 'pending' : 'quiet'
  return { state, tone }
}

function base(root: string, kind: Kind, id: number, title: string, updated: string) {
  const url = `${root}/${paths[kind]}/${number(id)}`
  return { kind, id, title, updated, url, webUrl: kind === 'deployment' ? `${root}/deployments` : url }
}
function ticket(root: string, kind: 'pr' | 'issue', row: Row): Item {
  const item = base(root, kind, row.number, row.title, row.updatedAt)
  if (kind === 'issue') return { ...item, ...status(row), subtitle: `${row.comments.totalCount} comment${row.comments.totalCount === 1 ? '' : 's'}` }
  return { ...item, ...status(row.isDraft && row.state === 'OPEN' ? { state: 'draft' } : row), branch: row.baseRefName, subtitle: `${row.headRefName} → ${row.baseRefName}` }
}
function runItem(root: string, row: Row): Item {
  return { ...base(root, 'run', row.id, `${row.name || row.path} #${row.run_number}`, row.updated_at), ...status(row),
    branch: row.head_branch, sha: row.head_sha, attempt: number(row.run_attempt), subtitle: `${row.event} · ${row.head_branch || row.head_sha?.slice(0, 7)}` }
}
function deployment(root: string, row: Row, latest?: Row): Item {
  const sha = row.sha ?? row.commitOid, branch = row.ref?.name ?? (typeof row.ref === 'string' ? row.ref : undefined)
  return { ...base(root, 'deployment', row.id ?? row.databaseId, row.environment, latest?.created_at ?? latest?.createdAt ?? row.updated_at ?? row.updatedAt),
    ...status(latest ?? {}), sha, branch, subtitle: [branch !== sha && branch, sha?.slice(0, 7)].filter(Boolean).join(' · ') }
}
const deploymentFields = 'databaseId environment commitOid createdAt updatedAt ref{name} latestStatus{state createdAt description}'
const common = 'number title updatedAt state'
const pr = `${common} isDraft baseRefName headRefName`
const issue = `${common} comments { totalCount }`

/** One recent page; deployment summaries include the latest status without a request per row. */
export async function browse(gh: Gh, cwd: string, kind: Kind, signal: AbortSignal): Promise<Listing> {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.includes('\0') || !Object.hasOwn(paths, kind)) throw new Error('Invalid GitHub browse request')
  signal.throwIfAborted()
  const result = await gh(['repo', 'view', '--json', 'url'], { cwd, signal })
  if (result.code !== 0) throw problemOf(result)
  const ref = repository(JSON.parse(result.stdout).url)
  const { graph, rest } = reads(gh, ref, signal)
  const repo = `${ref.owner}/${ref.repo}`
  if (kind === 'run') return { repo, items: (await rest('actions/runs?per_page=30')).workflow_runs.map((r: Row) => runItem(ref.root, r)) }
  const field = kind === 'pr' ? 'pullRequests' : paths[kind]
  const fields = kind === 'deployment' ? deploymentFields : kind === 'issue' ? issue : pr
  const data = await graph(`${field}(first:30, orderBy:{field:${kind === 'deployment' ? 'CREATED_AT' : 'UPDATED_AT'}, direction:DESC}) { nodes { ${fields} } }`)
  return { repo, items: data[field].nodes.map((r: Row) => kind === 'deployment' ? deployment(ref.root, r, r.latestStatus) : ticket(ref.root, kind, r)) }
}

async function issueDetail({ graph, warnings }: Reads, { root, id }: Ref, brief: boolean): Promise<Detail> {
  const extra = brief ? '' : 'body labels(first:50){nodes{name}} assignees(first:50){nodes{login}}'
  const { issue: row } = await graph(`issue(number:${id}) { ${common} ${extra} comments(last:${brief ? 1 : 30}){totalCount nodes{createdAt author{login} ${brief ? '' : 'body isMinimized'}}} }`)
  if (!row) throw new Error(`Issue #${id} unavailable`)
  const comments = row.comments.nodes.map((c: Row) => ({ author: c.author?.login ?? 'ghost', body: c.isMinimized ? '[hidden]' : c.body ?? '', at: c.createdAt }))
  const item = ticket(root, 'issue', row)
  if (brief) return { item, comments }
  if (row.comments.totalCount > comments.length) warnings.push('Showing the latest 30 comments')
  return { item, comments, body: row.body, labels: row.labels.nodes.map((l: Row) => l.name), assignees: row.assignees.nodes.map((a: Row) => a.login) }
}

async function runDetail({ rest, partial, warnings }: Reads, { root, id }: Ref, brief: boolean): Promise<Detail> {
  const item = runItem(root, await rest(`actions/runs/${id}`))
  if (brief) return { item }
  const jobs = await partial('Jobs', async () => {
    const page = await rest(`actions/runs/${id}/attempts/${item.attempt}/jobs?per_page=100`)
    if (page.total_count > page.jobs.length) warnings.push('Showing the first 100 jobs')
    return page.jobs.map((j: Row, i: number) => ({ id: number(j.id), number: i + 1, name: j.name, url: `${item.url}/job/${j.id}`, ...status(j),
      steps: (j.steps ?? []).map((s: Row) => ({ name: s.name, number: s.number, ...status(s) })) }))
  })
  return { item, jobs }
}

async function statuses({ partial, rest }: Reads, id: number, brief: boolean) {
  return partial(`Deployment #${id} statuses`, async (): Promise<Row[]> => {
    const rows = await rest(`deployments/${number(id)}/statuses?per_page=${brief ? 1 : 30}`)
    if (!Array.isArray(rows)) throw new Error('Invalid status history')
    return rows
  })
}
// Opt in via the entire latest deployment status description (only on success):
// serving_sha=<40 lowercase hex digits> traffic=<integer 0–100>%
// The deployment supplies the environment and SHA. Never parse job or run text.
function deploymentEvidence(records: { item: Item; latest?: Row }[]) {
  const reports: string[] = []
  for (const { item, latest } of records) {
    if (latest?.state !== 'success' && latest?.state !== 'SUCCESS') continue
    if (latest.environment && latest.environment !== item.title) continue
    if (typeof item.sha !== 'string' || !/^[a-f0-9]{40}$/.test(item.sha) || !item.title?.trim()) continue
    const report = `GitHub reported successful deployment #${item.id} of ${item.sha} to ${JSON.stringify(item.title)}.`
    const traffic = typeof latest.description === 'string' && /^serving_sha=([a-f0-9]{40}) traffic=(0|[1-9]\d?|100)%$/.exec(latest.description)
    reports.push(traffic && traffic[1] === item.sha
      ? `${report} That status reported ${traffic[2]}% traffic for this SHA, not independently verified or necessarily current.`
      : `${report} Serving revision unknown. Environment success does not verify live traffic.`)
  }
  return reports.join(' ') || 'Successful deployment unknown. Serving revision unknown.'
}

async function deploymentDetail(api: Reads, { root, id }: Ref, brief: boolean): Promise<Detail> {
  const row = await api.rest(`deployments/${id}`)
  const history = await statuses(api, id, brief)
  const item = deployment(root, row, history?.[0])
  const evidence = deploymentEvidence(item.id === id ? [{ item, latest: history?.[0] }] : [])
  if (brief) return { item, evidence }
  return { item, body: row.description ?? '', evidence, comments: history?.reverse().map(s => ({
    author: s.creator?.login ?? 'ghost', at: s.created_at, body: [s.state, s.description].filter(Boolean).join(' · '),
  })) }
}

// workflow_run.head_sha can be the default branch tip, NOT the triggering commit.
// Only a workflow explicitly naming its source in run-name can attribute that run here.
// Same-head candidates stay visible on inspection but never enter the watch snapshot.
async function delivery(api: Reads, ref: Ref, sha: string, branch: string, merged: number, brief: boolean) {
  const { rest, partial, warnings } = api
  // A preview can share the final commit and receive a status after merge.
  const sinceMerge = (created: unknown) => typeof created === 'string' && Date.parse(created) >= merged
  const runs = (query: string) => rest(`actions/runs?${query}&per_page=30`).then(page => {
    if (!Array.isArray(page.workflow_runs)) throw new Error('Invalid workflow runs')
    return (page.workflow_runs as Row[]).filter(r => sinceMerge(r.created_at))
  })
  const [head, downstream, deployments] = await Promise.all([
    partial('Merge runs', () => runs(`head_sha=${sha}`)),
    partial('Downstream runs', () => runs('event=workflow_run')),
    partial('Deployments', async () => {
      const data = await api.graph(`object(oid:"${sha}") { ... on Commit {
        deployments(first:30, orderBy:{field:CREATED_AT, direction:DESC}) { totalCount nodes { ${deploymentFields} } }
      } }`)
      const page = data.object.deployments
      if (page.totalCount > page.nodes.length) warnings.push('Showing the latest 30 deployments')
      return (page.nodes as Row[]).filter(d => d.commitOid === sha && sinceMerge(d.createdAt))
        .map(d => ({ item: deployment(ref.root, d, d.latestStatus), latest: d.latestStatus }))
    }),
  ])
  const items = (head ?? []).filter(r => r.head_sha === sha && r.event === 'push' && r.head_branch === branch).map(r => runItem(ref.root, r))
  const evidence = [items.length ? `Push runs match the merge SHA on ${branch}.` : `No matching push run found on ${branch}.`]
  const unique = new Map([...(head ?? []), ...(downstream ?? [])].filter(r => r.event === 'workflow_run').map(r => [r.id, r]))
  let attributed = false, candidates = false
  for (const row of unique.values()) {
    const source = /(?:^|\s)(?:source_sha|upstream_sha)[:=]\s*([a-f0-9]{40})(?:\s|$)/i.exec(row.display_title)?.[1]?.toLowerCase()
    if (source === sha) {
      items.push({ ...runItem(ref.root, row), subtitle: `workflow_run · source SHA in run title: ${sha.slice(0, 7)}` })
      attributed = true
    } else if (!source && row.head_sha === sha && !brief) {
      items.push({ ...runItem(ref.root, row), subtitle: 'workflow_run · same head, source unconfirmed' })
      candidates = true
    }
  }
  if (!attributed) evidence.push('Downstream trigger unknown.')
  if (candidates) evidence.push('A matching workflow_run head does not identify the triggering commit.')
  evidence.push(deploymentEvidence(deployments ?? []))
  return { delivery: [...items, ...(deployments ?? []).map(d => d.item)], evidence: evidence.join(' ') }
}

async function prDetail(api: Reads, ref: Ref, brief: boolean): Promise<Detail> {
  const { pullRequest: row } = await api.graph(`pullRequest(number:${ref.id}) { ${pr} mergedAt mergeCommit{oid} }`)
  if (!row) throw new Error(`Pull request #${ref.id} unavailable`)
  const item = ticket(ref.root, 'pr', row)
  const detail: Detail = { item }
  if (!brief) detail.related = await api.partial('Linked issues', async () => {
    const data = await api.graph(`pullRequest(number:${ref.id}) { closingIssuesReferences(first:30){nodes{url ${issue}}} }`)
    return data.pullRequest.closingIssuesReferences.nodes.map((r: Row) => {
      const linked = reference(r.url)
      if (linked.host !== ref.host || linked.kind !== 'issue') throw new Error('Invalid linked issue')
      return ticket(linked.root, 'issue', r)
    })
  })
  if (item.state !== 'merged') return detail
  const merged = typeof row.mergedAt === 'string' ? Date.parse(row.mergedAt) : NaN
  if (Number.isFinite(merged)) detail.mergedAt = row.mergedAt
  const sha = row.mergeCommit?.oid
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha) || !item.branch) return { ...detail, evidence: 'Delivery unknown: missing merge SHA or base branch.' }
  detail.mergeSha = sha
  if (!detail.mergedAt) return { ...detail, evidence: 'Delivery unknown: missing or invalid merge time.' }
  return { ...detail, ...await delivery(api, ref, sha, item.branch, merged, brief) }
}

/** Brief reads omit jobs, linked issues, unconfirmed runs and conversation bodies. */
export async function inspect(gh: Gh, url: string, signal: AbortSignal, brief = false): Promise<Detail> {
  const ref = reference(url), api = reads(gh, ref, signal)
  const details = { issue: issueDetail, pr: prDetail, deployment: deploymentDetail, run: runDetail }
  const detail = await details[ref.kind](api, ref, brief)
  if (api.warnings.length) detail.warning = api.warnings.join('; ')
  return detail
}

/** Never fetch logs during inspection. Check membership before requesting just this job; keep the tail. */
export async function log(gh: Gh, url: string, job: number, attempt: number, signal: AbortSignal): Promise<{ text: string }> {
  const ref = reference(url)
  if (ref.kind !== 'run') throw new Error('Expected a workflow run')
  number(attempt)
  const { rest } = reads(gh, ref, signal)
  const path = `actions/jobs/${number(job)}`
  const row = await rest(path)
  if (row.id !== job || row.run_id !== ref.id || row.run_attempt !== attempt) throw new Error('Job does not match the run and attempt')
  const text: string = await rest(`${path}/logs`, true)
  return { text: text.length > 100_000 ? `… earlier lines omitted …\n${text.slice(-99_950)}` : text }
}

/** One read for a hover card, without fetching comments, checks or delivery. */
export async function preview(gh: Gh, url: string, signal: AbortSignal): Promise<Preview> {
  const ref = reference(url)
  if (ref.kind !== 'pr' && ref.kind !== 'issue') throw new Error('Expected a pull request or issue')
  const field = ref.kind === 'pr' ? 'pullRequest' : 'issue'
  const { card } = await reads(gh, ref, signal).graph(`card: ${field}(number: ${ref.id}) { title state bodyText ${ref.kind === 'pr' ? 'isDraft' : ''} }`)
  if (!card?.title) throw new Error('GitHub preview unavailable')
  return {
    title: card.title.slice(0, 200),
    state: card.isDraft && card.state === 'OPEN' ? 'draft' : card.state.toLowerCase(),
    summary: card.bodyText.replace(/\s+/g, ' ').trim().slice(0, 240),
  }
}
