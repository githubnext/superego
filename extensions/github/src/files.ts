// github, daemon half: a pull request's files changed, asked for only as the pane shows them, never by the poller. The
// list a page at a time (`gh api graphql`, which gives each file's counts but no patch), with what the repository's
// .gitattributes marks generated; then the patches of the few files the pane scrolls to (`gh api` on GitHub's files API, a
// page of `PATCH_CHUNK`), never the whole diff. Each answer says the rate limit left, for the host's hold.
import { createHash } from 'node:crypto'
import { GhError, problemOf, splitResponse, type Gh } from './gh.ts'
import { FILES_PAGE, type ChangedFile, type FilePatch, type PrRef } from './shared.ts'

/** What's left of the rate limit, when GitHub said. */
export type Rate = { remaining?: number; resetAt?: number }
/** A page of the list: its files, its head, how many files there are in all and lines they add and remove, and the cursor of the next page if any. */
export type ListedPage = { head: string; total: number; additions: number; deletions: number; files: Omit<ChangedFile, 'generated'>[]; next?: string; rate: Rate }

/** Over this many characters, a patch isn't sent to the window: GitHub's link stands in for it. */
export const MAX_PATCH = 4_000_000

const CHANGE: Record<string, ChangedFile['change']> = { ADDED: 'added', DELETED: 'removed', MODIFIED: 'modified', RENAMED: 'renamed', COPIED: 'copied', CHANGED: 'changed' }

/** Where a file's diff is on GitHub: the pull request's files, at the file (GitHub's anchor, its path's SHA-256). */
export const fileUrl = (ref: PrRef, path: string) => `${ref.url}/files#diff-${createHash('sha256').update(path).digest('hex')}`

/** One page of a pull request's files changed (after `cursor`), in one GraphQL query. */
export async function fetchFilesPage(gh: Gh, ref: PrRef, cursor: string | undefined, signal?: AbortSignal): Promise<ListedPage> {
  const query = `query {
  rateLimit { remaining resetAt }
  repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) {
    headRefOid changedFiles additions deletions
    files(first: ${FILES_PAGE}${cursor ? `, after: ${JSON.stringify(cursor)}` : ''}) { pageInfo { hasNextPage endCursor } nodes { path additions deletions changeType } }
  } }
}`
  const run = await gh(['api', 'graphql', '-i', '--hostname', ref.host, '-f', `query=${query}`], signal ? { signal } : {})
  const { headers, body } = splitResponse(run.stdout)
  let parsed: { data?: any; errors?: { type?: string; message: string }[] } | undefined
  try { parsed = body.trim() ? JSON.parse(body) : undefined } catch { parsed = undefined }
  if (parsed?.errors?.some((e) => e.type === 'RATE_LIMITED')) throw new GhError({ kind: 'rate-limited', message: parsed.errors[0]!.message }, Number(headers['x-ratelimit-reset']) * 1000 || undefined)
  const pr = parsed?.data?.repository?.pullRequest
  if (!pr) {
    if (parsed?.data && !parsed.errors?.length) throw new GhError({ kind: 'not-found', message: `No pull request ${ref.owner}/${ref.repo}#${ref.number}, or no access to it` })
    throw problemOf(run.code === 0 && parsed?.errors ? { ...run, stderr: parsed.errors.map((e) => e.message).join('; ') } : run, headers)
  }
  const files = ((pr.files?.nodes ?? []) as any[]).filter(Boolean).map((n) => ({
    path: String(n.path), additions: Number(n.additions) || 0, deletions: Number(n.deletions) || 0, change: CHANGE[String(n.changeType)] ?? 'modified', url: fileUrl(ref, String(n.path)),
  }))
  const rate = parsed!.data.rateLimit as { remaining?: number; resetAt?: string } | undefined
  return {
    head: String(pr.headRefOid ?? ''), total: Number(pr.changedFiles) || files.length, additions: Number(pr.additions) || 0, deletions: Number(pr.deletions) || 0, files,
    ...(pr.files?.pageInfo?.hasNextPage && pr.files.pageInfo.endCursor ? { next: String(pr.files.pageInfo.endCursor) } : {}),
    rate: { ...(typeof rate?.remaining === 'number' ? { remaining: rate.remaining } : {}), ...(rate?.resetAt && Date.parse(rate.resetAt) ? { resetAt: Date.parse(rate.resetAt) } : {}) },
  }
}

/** `gh api -i` of a REST path: its status, body (parsed) and rate limit; throws a `GhError` when it fails (but a 404, `status`). */
async function rest(gh: Gh, host: string, path: string, signal?: AbortSignal): Promise<{ status: number; body: any; rate: Rate }> {
  const run = await gh(['api', '-i', '--hostname', host, path], signal ? { signal } : {})
  const { status, headers, body } = splitResponse(run.stdout)
  const rate: Rate = {
    ...(headers['x-ratelimit-remaining'] !== undefined ? { remaining: Number(headers['x-ratelimit-remaining']) } : {}),
    ...(Number(headers['x-ratelimit-reset']) ? { resetAt: Number(headers['x-ratelimit-reset']) * 1000 } : {}),
  }
  if (status === 404) return { status, body: undefined, rate }
  if (run.code !== 0 || !status || status >= 400) throw problemOf(run, headers)
  try { return { status, body: JSON.parse(body), rate } } catch { throw new GhError({ kind: 'failed', message: `GitHub's answer to ${path} wasn't JSON` }) }
}

/**
 * The patches of files `chunk * size` on (a page of GitHub's files API), with the commit they're at when GitHub says
 * (a file's `blob_url` names it; none for a removed file's).
 */
export async function fetchPatches(gh: Gh, ref: PrRef, chunk: number, size: number, signal?: AbortSignal): Promise<{ files: FilePatch[]; heads: string[]; rate: Rate }> {
  const { body, rate } = await rest(gh, ref.host, `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files?per_page=${size}&page=${chunk + 1}`, signal)
  if (!Array.isArray(body)) throw new GhError({ kind: 'not-found', message: `No pull request ${ref.owner}/${ref.repo}#${ref.number}, or no access to it` })
  const heads: string[] = []
  const files = body.map((f: any): FilePatch => {
    const head = f.status !== 'removed' ? /\/blob\/([0-9a-f]{40})\//.exec(String(f.blob_url ?? ''))?.[1] : undefined
    if (head) heads.push(head)
    const patch = typeof f.patch === 'string' ? f.patch : undefined
    return {
      path: String(f.filename), ...(f.previous_filename ? { previous: String(f.previous_filename) } : {}),
      ...(patch !== undefined && patch.length <= MAX_PATCH ? { patch } : {}), ...(patch !== undefined && patch.length > MAX_PATCH ? { tooLarge: true } : {}),
    }
  })
  return { files, heads, rate }
}

/** Over this many characters, a pull request's whole diff isn't grouped by intent: too much to read in one. */
export const MAX_DIFF = 8_000_000

/** A pull request's whole diff, as git writes it (GitHub's diff media type), with the rate limit left. */
export async function fetchDiff(gh: Gh, ref: PrRef, signal?: AbortSignal): Promise<{ diff: string; rate: Rate }> {
  const run = await gh(['api', '-i', '--hostname', ref.host, '-H', 'Accept: application/vnd.github.diff', `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`], signal ? { signal } : {})
  const { status, headers, body } = splitResponse(run.stdout)
  const rate: Rate = {
    ...(headers['x-ratelimit-remaining'] !== undefined ? { remaining: Number(headers['x-ratelimit-remaining']) } : {}),
    ...(Number(headers['x-ratelimit-reset']) ? { resetAt: Number(headers['x-ratelimit-reset']) * 1000 } : {}),
  }
  if (status === 404) throw new GhError({ kind: 'not-found', message: `No pull request ${ref.owner}/${ref.repo}#${ref.number}, or no access to it` })
  // GitHub won't make a diff past its own limits (20,000 lines, 300 files): it answers 406 or 422.
  if (status === 406 || status === 422) throw new GhError({ kind: 'failed', message: 'GitHub says this diff is too large to send whole' })
  if (run.code !== 0 || !status || status >= 400) throw problemOf(run, headers)
  if (body.length > MAX_DIFF) throw new GhError({ kind: 'failed', message: 'This diff is too large to group by intent' })
  return { diff: body, rate }
}

/** The repository's own .gitattributes at `head` (its root's only), or '' when it has none. */
export async function fetchAttributes(gh: Gh, ref: PrRef, head: string, signal?: AbortSignal): Promise<{ text: string; rate: Rate }> {
  const { body, rate } = await rest(gh, ref.host, `repos/${ref.owner}/${ref.repo}/contents/.gitattributes?ref=${head}`, signal)
  const text = body && typeof body.content === 'string' ? Buffer.from(body.content, 'base64').toString('utf8') : ''
  return { text, rate }
}
