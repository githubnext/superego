// What both halves of github agree on: what it is, how a pull request is named (its key, from its URL), what a thread
// keeps of its pull requests (state) and shows (facts), what the pane reads, and the words and marks a pull request's
// state is said with, in the window and to the agent alike.
import { mentionRef, type ExtensionAbout, type ThreadInfo } from '@superegotools/protocol'
import { ACTIVITY, type Follow } from './activity.ts'
import type { Tracked } from './activity-watch.ts'

/** The kind of pane that shows one pull request: `{ url }`. */
export const PANE = 'pull-request'

export const about = {
  name: 'github', version: '1.7.0', api: '^5.105', title: 'GitHub', group: 'beside',
  description: "Follow pull requests, issues, runs and deployments on a thread. Uses this machine's gh.",
  panes: { [ACTIVITY]: 'GitHub issues, workflow runs, deployments and pull request delivery. Params: { url?, job? }', [PANE]: 'a GitHub pull request: state, description, checks, reviews, conversation, unresolved review comments, and changed files with diffs. Params: { url }' },
} satisfies ExtensionAbout

// ── Names ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Actions: attach a pull request to a thread by its URL, detach one (by key), poll now (a thread's, one, or all). */
export const ATTACH = 'github.attach'
export const DETACH = 'github.detach'
export const REFRESH = 'github.refresh'
/** Actions: watch a thread's pull request (its agent woken when its checks finish or it's reviewed), or stop. */
export const WATCH = 'github.watch'
export const UNWATCH = 'github.unwatch'
/** A read: one pull request as the pane shows it, and the threads on this machine that have it (`PrView`). */
export const PR = 'github.pr'
/** Reads: a page of a pull request's files changed (`FilesPage`), and a few files' patches (`PatchesAnswer`). */
export const FILES = 'github.files'
export const PATCHES = 'github.patches'
/**
 * A read: a pull request's whole diff, grouped by intent (`IntentsAnswer`), for the Files' By intent. On the model of
 * the thread it's beside (the Quick model, for another kind of agent's), only when the user says to (`group: true`);
 * else it's `ungrouped`.
 */
export const INTENTS = 'github.intents'
/** A read: the open pull requests of the repository a folder is in, as `@pr:` offers them (`OpenPrs`). */
export const OPEN_PRS = 'github.open'
/** A live value: this machine's `gh`, as Settings says it (`GhStatus`). */
export const STATUS = 'github.status'
/** Its settings section, drawn by the UI half. */
export const SECTION = 'github'
/** The agent's tools. */
export const VIEW_TOOL = 'pr_view'
export const ATTACH_TOOL = 'pr_attach'
export const DETACH_TOOL = 'pr_detach'
export const WATCH_TOOL = 'pr_watch'
/** The kind of the notices it tells a thread (`NoticeData`), drawn by the UI half. */
export const NOTICE = 'github.event'
/** The prompt section about the thread's pull request. */
export const PROMPT_SECTION = 'pull_request'

// ── Naming a pull request ────────────────────────────────────────────────────────────────────────────────────────
/** A pull request, by host, repository and number: `github.com/owner/repo#123`. */
export type PrKey = string
export type PrRef = { key: PrKey; url: string; host: string; owner: string; repo: string; number: number }

/**
 * A pull request's URL, anywhere in a text (GitHub Enterprise's too: any host). Only a host gh is signed in to is asked
 * about (`unknown-host` otherwise): a URL is anyone's to write.
 */
export const PR_URL = /https?:\/\/([\w.-]+(?::\d+)?)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g

/** A pull request's URL taken apart, or undefined when it isn't one. Anything after its number (`/files`, `#…`) is left off. */
export function parsePr(url: string): PrRef | undefined {
  const m = new RegExp(PR_URL.source).exec(url.trim())
  if (!m || m.index !== 0) return undefined
  const [, host, owner, repo, number] = m as unknown as [string, string, string, string, string]
  const key = `${host.toLowerCase()}/${owner}/${repo}#${Number(number)}`
  return { key, url: `https://${host}/${owner}/${repo}/pull/${Number(number)}`, host: host.toLowerCase(), owner, repo, number: Number(number) }
}

/**
 * The kind of mention that names a pull request: `@pr:owner/repo#123` (on github.com), `@pr:host/owner/repo#123` (on
 * another host). Sent, it's drawn as a `pr:<id>` link, which opens it in the pane.
 */
export const MENTION = 'pr'

/** How a mention names a pull request: `owner/repo#123`, its host first where that isn't github.com. */
export const mentionIdOf = (ref: Pick<PrRef, 'host' | 'owner' | 'repo' | 'number'>) =>
  `${ref.host === 'github.com' ? '' : `${ref.host}/`}${ref.owner}/${ref.repo}#${ref.number}`

/**
 * What Ask to merge sends the thread, as the user's words: the pull request by its mention, so the agent's told which
 * one. It merges as the repository's own rules say, as for any request.
 */
export const mergeAsk = (ref: Pick<PrRef, 'host' | 'owner' | 'repo' | 'number'>) => `Merge ${mentionRef(MENTION, mentionIdOf(ref))}`

/**
 * What Open pull request sends the thread, as the user's words: the agent opens it as the repository's own rules say
 * (its title, description and template), with `gh pr create`, which attaches it.
 */
export const OPEN_ASK = 'Open a pull request for this branch'

/** The pull request a mention names (`mentionIdOf`), or undefined when it names none. */
export function prOfMention(id: string): PrRef | undefined {
  const m = /^(?:([\w.-]+(?::\d+)?)\/)?([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(id.trim())
  return m ? parsePr(`https://${m[1] ?? 'github.com'}/${m[2]}/${m[3]}/pull/${m[4]}`) : undefined
}

/** An open pull request of a folder's repository, as `@pr:` offers it: its title is for the menu only. */
export type OpenPr = { url: string; number: number; title: string; draft: boolean }
/** `OPEN_PRS`' answer: the repository's open pull requests, newest first (none yet while gh is first asked). */
export type OpenPrs = { prs: OpenPr[] }

/** Every pull request a text names, each once, in order. */
export function prsIn(text: string): PrRef[] {
  const found = new Map<string, PrRef>()
  for (const m of text.matchAll(PR_URL)) {
    const ref = parsePr(m[0])
    if (ref && !found.has(ref.key)) found.set(ref.key, ref)
  }
  return [...found.values()]
}

/** A key taken apart (it holds all a URL does). */
export function refOf(key: PrKey): PrRef | undefined {
  const m = /^([^/]+)\/([^/]+)\/([^#]+)#(\d+)$/.exec(key)
  return m ? parsePr(`https://${m[1]}/${m[2]}/${m[3]}/pull/${m[4]}`) : undefined
}

// ── What a thread keeps and shows ────────────────────────────────────────────────────────────────────────────────
/**
 * How a pull request came to a thread: its agent ran `gh pr create` (`created`), the thread's own branch has it
 * (`branch`), a child thread opened it (`lane`), the user attached it (`hand`), or the agent did (`agent`, `pr_attach`).
 */
export type How = 'created' | 'branch' | 'lane' | 'hand' | 'agent'
/**
 * A watch on a thread's pull request: its agent is woken when its checks finish (`checks`) or it's reviewed (`reviews`,
 * new review comments too); both unless said. `until: 'checks'`: once, when its checks next finish. Over once merged or
 * closed.
 */
export type Watch = { checks?: boolean; reviews?: boolean; until?: 'checks' }
export type PrLink = { key: PrKey; url: string; how: How; at: number; watch?: Watch }

export type PrState = 'open' | 'draft' | 'merged' | 'closed'
export type Checks = 'passing' | 'failing' | 'pending' | 'none'
export type Review = 'approved' | 'changes' | 'required' | 'none'
export type Mergeable = 'mergeable' | 'conflicting' | 'unknown'

/**
 * Why a pull request's state isn't known (or isn't current): `gh` isn't installed (`missing`) or signed in
 * (`signed-out`) on the thread's machine, or not to its host (`unknown-host`: it isn't asked), GitHub says there's no
 * such pull request or no access (`not-found`), it's rate-limited, or the call failed. `message` is what went wrong, as
 * said.
 */
export type GhProblem = { kind: 'missing' | 'signed-out' | 'unknown-host' | 'not-found' | 'rate-limited' | 'failed'; message: string }

/**
 * What the marks and the card need of a pull request: small. `title`, `state` and `branch` (its head's) are unknown
 * until it was first fetched (with `gh` missing, say: then `error` says why).
 */
export type PrSummary = {
  key: PrKey; url: string; number: number; repo: string
  title?: string
  state?: PrState
  branch?: string
  checks: Checks; failing: number
  review: Review; unresolved: number
  mergeable?: Mergeable
  error?: GhProblem
}

/** A thread's pull request as clients see it (`facts.github.prs`): its summary and how it came. */
export type PrFact = PrSummary & { how: How; at: number; watch?: Watch }
/**
 * `facts.github`: the thread's pull requests, newest first; `pushed`, its own branch (a worktree's), pushed with no pull
 * request on GitHub when last looked at: Open pull request offers to ask the agent for one. Absent while it has neither.
 */
export type GithubFacts = { activity?: Follow[]; prs: PrFact[]; pushed?: string }

/**
 * What the daemon half keeps with each thread: its pull requests, those detached by hand (never attached again by
 * itself), their summaries, and the tip of the thread's branch's upstream when it last looked for a pull request there
 * (`pushed`: the branch, when it found none).
 */
export type GithubState = { activity?: Tracked[]; prs: PrLink[]; detached: PrKey[]; summaries: Record<PrKey, PrSummary>; looked?: string; pushed?: string }

/**
 * A notice's data (`NOTICE`): what happened (an event's kind: `checks-failed`, `checks-passed`, `changes`, `approved`,
 * `comments`, `merged`, `closed`) to which pull request, said in a headline and a line of detail. `watched`: it's for the
 * agent watching it, and wakes it (unless the thread's wake budget held it: the notice says so).
 */
export type NoticeData = { event: string; key: PrKey; url: string; number: number; headline: string; detail?: string; watched?: boolean }

/** What a watch wakes the agent for, in words: "checks and reviews", "checks, once". */
export function watchWord(watch: Watch): string {
  if (watch.until === 'checks') return 'checks, once'
  const what = [watch.checks !== false && 'checks', watch.reviews !== false && 'reviews'].filter(Boolean)
  return what.join(' and ') || 'nothing'
}

// ── What the pane reads ──────────────────────────────────────────────────────────────────────────────────────────
/** A check on the pull request's head: its result, where its run is, and when it started and finished (ms). */
export type Check = { name: string; result: 'pass' | 'fail' | 'pending' | 'skipped'; url?: string; runId?: number; startedAt?: number; completedAt?: number }
/** A reviewer's latest review. */
export type ReviewBy = { who: string; verdict: 'approved' | 'changes' | 'commented' | 'dismissed' | 'pending'; at?: number; url?: string }
/**
 * An unresolved review thread: where (`side`: the old file's line, `LEFT`, or the new one's), its first comment and who
 * wrote it. `outdated`: on lines changed since.
 */
export type ReviewComment = { path: string; line?: number; side?: 'LEFT' | 'RIGHT'; body: string; who: string; url?: string; outdated: boolean }

/** A pull request, all the pane and `pr_view` show of it, as last fetched (`polledAt`); `createdAt`, when it was opened (ms). */
export type PrDetail = PrSummary & {
  base?: string; head?: string; author?: string; createdAt?: number
  checkList: Check[]; reviews: ReviewBy[]; comments: ReviewComment[]
  polledAt?: number
}

/**
 * A remark in a pull request's conversation: a top-level comment, or a review with words (its `verdict`). `hidden`: a
 * maintainer hid it (GitHub's reason: spam, off-topic, outdated…); its body isn't kept.
 */
export type Remark = { who: string; body: string; at?: number; url?: string; verdict?: ReviewBy['verdict']; hidden?: string }
/**
 * A pull request's description and conversation, as last fetched (`fetchedAt`): asked for by the pane and `pr_view`
 * only, never by the poll. `remarks` oldest first, the last `CONVERSATION` comments and reviews; `earlier`, how many
 * more there are on GitHub.
 */
export type Conversation = { body: string; remarks: Remark[]; earlier: number; fetchedAt: number }
/** How many comments, and how many reviews, a conversation is fetched with: the latest. */
export const CONVERSATION = 50

/**
 * `github.pr`'s answer: the pull request, and the threads on this machine that have it (archived ones too). With
 * `conversation: true` asked, its description and conversation; none when they couldn't be fetched (`pr.error` says why).
 */
export type PrView = { pr: PrDetail; threads: { id: string; title: string; archived: boolean }[]; conversation?: Conversation }

/** This machine's `gh`: whether it's there, and who it's signed in as where. */
export type GhStatus = {
  installed: boolean
  version?: string
  hosts: { host: string; login?: string; ok: boolean; error?: string }[]
  /** What's wrong, when something is: not installed, not signed in, or it couldn't be asked. */
  problem?: string
  /** What else went wrong lately (saving what it knows, a poll, looking at a thread's branch), until it goes right. */
  troubles?: string[]
  checkedAt: number
}

// ── Its files changed ────────────────────────────────────────────────────────────────────────────────────────────
/**
 * A file a pull request changes, as listed (no patch: that's fetched apart, as it's looked at): how many lines it adds
 * and removes, how, whether the repository's .gitattributes marks it `linguist-generated`, and where it is on GitHub.
 */
export type ChangedFile = {
  path: string; additions: number; deletions: number
  change: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed'
  generated?: boolean
  url: string
}
/** How many files a page of the list has (GraphQL's most). */
export const FILES_PAGE = 100
/** How many files GitHub lists, and gives the diffs of, at most, however many a pull request changes: the rest are on GitHub only. */
export const FILES_CAP = 3000
/** How many files' patches are fetched at once: a page of GitHub's files API, those around the one looked at. */
export const PATCH_CHUNK = 10

/**
 * `github.files`' answer: page `page` of the files changed at commit `head`. `total`: how many it changes (adding and
 * removing so many lines), of which GitHub lists at most `FILES_CAP`. `more`: there's a next page. `moved`: its head isn't `head` asked for anymore (pushed
 * to): ask again from the first page.
 */
export type FilesPage = { head: string; total: number; additions: number; deletions: number; page: number; files: ChangedFile[]; more: boolean; moved?: boolean }

/**
 * A file's patch, as GitHub's files API gives it: the hunks only (no `diff --git` head). None when GitHub leaves it out
 * (a binary file, or a diff too large for it), or when it's too large to send (`tooLarge`). `previous`: its path before
 * a rename.
 */
export type FilePatch = { path: string; previous?: string; patch?: string; tooLarge?: boolean }
/** `github.patches`' answer: the patches of files `chunk * PATCH_CHUNK` on; `moved` as `FilesPage`'s. */
export type PatchesAnswer = { files: FilePatch[]; moved?: boolean }

/**
 * Which paths a .gitattributes marks `linguist-generated` (`-linguist-generated`, `!linguist-generated` or `=false`
 * unmarking them again, the last line that matches a path deciding). Patterns as git reads them: one without a slash
 * matches a name at any depth, one with a slash from the root; `*` within a name, `**` across folders. As in git, a
 * pattern that names a folder doesn't reach the files in it (`dist/**` does).
 */
export function generatedBy(attributes: string): (path: string) => boolean {
  const rules: { match: RegExp; on: boolean }[] = []
  for (const raw of attributes.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const [pattern, ...attrs] = line.split(/\s+/)
    const said = attrs.find((a) => /^[-!]?linguist-generated(=.*)?$/.test(a))
    if (!pattern || !said || pattern.endsWith('/')) continue
    const on = !/^[-!]/.test(said) && !/=(false|0)$/i.test(said)
    rules.push({ match: globOf(pattern), on })
  }
  return (path) => {
    let on = false
    for (const rule of rules) if (rule.match.test(path)) on = rule.on
    return on
  }
}

/** A gitattributes pattern as a regular expression over a file's path from the repository's root. */
function globOf(pattern: string): RegExp {
  const anchored = pattern.includes('/')
  const p = pattern.replace(/^\//, '')
  let re = ''
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!
    if (c === '*' && p[i + 1] === '*') {
      // `**/` any folders (none too), a trailing `**` anything.
      if (p[i + 2] === '/') { re += '(?:.*/)?'; i += 2 } else { re += '.*'; i += 1 }
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}$`)
}

// ── Saying it ────────────────────────────────────────────────────────────────────────────────────────────────────
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The pull request that leads a list (the chip, the row): the newest open (or draft), else the newest. */
export const lead = <T extends PrSummary>(prs: readonly T[]): T | undefined =>
  prs.find((p) => p.state === 'open' || p.state === 'draft') ?? prs[0]

// ── Whose work it is ─────────────────────────────────────────────────────────────────────────────────────────────
/** The pane kind of Lead's board (profiles/lead): a thread showing one coordinates others. */
const LEAD_BOARD = 'lead-board'

/** A thread's own branch: its worktree's (`facts.worktrees`), if it has one. */
export const branchOf = (thread: Pick<ThreadInfo, 'facts'>) => {
  const tree = thread.facts?.worktrees as { branch?: unknown } | undefined
  return typeof tree?.branch === 'string' ? tree.branch : undefined
}

/**
 * Whether a pull request is the thread's own work: its agent opened it (`gh pr create`), or it's from the thread's own
 * branch. Not one attached by hand or by `pr_attach`, nor one merged on the way (a lead's lane's): those are someone
 * else's work the thread follows.
 */
export const ownPr = (pr: Pick<PrFact, 'how' | 'branch'>, branch: string | undefined) =>
  pr.how === 'created' || pr.how === 'branch' || (pr.how !== 'lane' && branch !== undefined && pr.branch === branch)

/**
 * Whether a thread coordinates others, so no pull request finishes its work: a child thread of its not archived (at
 * work, or waiting to be looked at), or a Lead board (its profile's, or the pane open beside it). `threads`, its
 * machine's.
 */
export const coordinates = (thread: Pick<ThreadInfo, 'id' | 'profile' | 'panes'>, threads: readonly Pick<ThreadInfo, 'parent' | 'archived'>[]) =>
  thread.profile?.name === 'lead' || Boolean(thread.panes?.some((p) => p.kind === LEAD_BOARD))
  || threads.some((t) => t.parent === thread.id && !t.archived)

/**
 * Whether `pr` merging finished the thread's work, so "Archive this thread" is offered (the notice, the pane, beside the
 * chip): it's merged and the thread's own, none of its others is open (nor a draft), it coordinates no others, and it
 * isn't archived already. Anywhere else, the pull request is only shown.
 */
export function archivesWith(
  thread: Pick<ThreadInfo, 'id' | 'archived' | 'facts' | 'profile' | 'panes'>, pr: Pick<PrFact, 'key' | 'state' | 'how' | 'branch'>,
  prs: readonly Pick<PrSummary, 'key' | 'state'>[], threads: readonly Pick<ThreadInfo, 'parent' | 'archived'>[],
): boolean {
  return !thread.archived && pr.state === 'merged' && ownPr(pr, branchOf(thread))
    && !(thread.facts?.github as GithubFacts | undefined)?.activity?.some((f) => f.item.kind === 'pr' && f.events.length)
    && !prs.some((p) => p.key !== pr.key && (p.state === 'open' || p.state === 'draft'))
    && !coordinates(thread, threads)
}
/** What the offer says: which thread it archives, beside a pull request that isn't it. */
export const ARCHIVE_LABEL = 'Archive this thread'

/** Its state in a word: "open", "draft", "merged", "closed"; "state unknown" before it was fetched. */
export const stateWord = (pr: PrSummary) => pr.state ?? 'state unknown'

/** What most needs saying of it, in a few words: "2 checks failing", "Changes requested", "Approved", "Merged"… */
export function word(pr: PrSummary): string {
  if (!pr.state) return pr.error ? 'Unknown' : 'Loading'
  if (pr.state === 'merged') return 'Merged'
  if (pr.state === 'closed') return 'Closed'
  if (pr.state === 'draft') return 'Draft'
  if (pr.checks === 'failing') return `${plural(pr.failing, 'check')} failing`
  if (pr.review === 'changes') return 'Changes requested'
  if (pr.mergeable === 'conflicting') return 'Conflicts'
  if (pr.checks === 'pending') return 'Checks running'
  if (pr.review === 'approved') return 'Approved'
  return 'Waiting for review'
}

/** It spelled out, in a line: "PR #123 open, checks failing, changes requested, 3 unresolved comments". */
export function spell(pr: PrSummary): string {
  return [`PR #${pr.number} ${stateWord(pr)}`, prProgress(pr)].filter(Boolean).join(', ')
}

export function prProgress(pr: PrSummary): string {
  const bits: string[] = []
  if (pr.state === 'open' || pr.state === 'draft') {
    if (pr.checks !== 'none') bits.push(`checks ${pr.checks === 'failing' ? `failing (${pr.failing})` : pr.checks}`)
    if (pr.review === 'changes') bits.push('changes requested')
    else if (pr.review === 'approved') bits.push('approved')
    else if (pr.review === 'required') bits.push('review required')
    if (pr.unresolved) bits.push(plural(pr.unresolved, 'unresolved comment'))
    if (pr.mergeable === 'conflicting') bits.push('conflicts')
  }
  return bits.join(', ')
}

/**
 * The road to merge: three segments, checks · review · merge, each how far along it is. All `merged` once merged;
 * none for a closed one. Merge is `ready` once checks pass and it's approved, `fail` with conflicts.
 */
export type Segment = 'pass' | 'fail' | 'pending' | 'changes' | 'ready' | 'merged' | 'todo'
export function road(pr: PrSummary): Segment[] {
  if (pr.state === 'merged') return ['merged', 'merged', 'merged']
  if (pr.state === 'closed' || !pr.state) return []
  const checks: Segment = pr.checks === 'passing' ? 'pass' : pr.checks === 'failing' ? 'fail' : pr.checks === 'pending' ? 'pending' : 'todo'
  const review: Segment = pr.review === 'approved' ? 'pass' : pr.review === 'changes' ? 'changes' : 'todo'
  const merge: Segment = pr.state === 'draft' ? 'todo' : pr.mergeable === 'conflicting' ? 'fail' : checks === 'pass' && review === 'pass' ? 'ready' : 'todo'
  return [checks, review, merge]
}

/** Whether it's open with nothing left on the road but merging: checks passed, approved, no conflicts. */
export const readyToMerge = (pr: PrSummary) => pr.state === 'open' && road(pr)[2] === 'ready'
/** Whether it's open (or a draft) with checks failing. */
export const failingChecks = (pr: PrSummary) => (pr.state === 'open' || pr.state === 'draft') && pr.checks === 'failing'

/**
 * Home's pull requests: those of `threads` (by machine) failing their checks, and those ready to merge, each once (by
 * the thread most recently active of those that have it), the latest first.
 */
export function homePrs<M extends { id: string }, T extends { id: string; activeAt: number; prs: readonly PrFact[] }>(machines: readonly M[], threads: (machine: M) => readonly T[]):
  { failing: { machine: M; thread: T; pr: PrFact }[]; ready: { machine: M; thread: T; pr: PrFact }[] } {
  const byKey = new Map<PrKey, { machine: M; thread: T; pr: PrFact }>()
  for (const machine of machines) {
    for (const thread of threads(machine)) {
      for (const pr of thread.prs) {
        const had = byKey.get(pr.key)
        if (!had || had.thread.activeAt < thread.activeAt) byKey.set(pr.key, { machine, thread, pr })
      }
    }
  }
  const all = [...byKey.values()].sort((a, b) => b.thread.activeAt - a.thread.activeAt)
  return { failing: all.filter(({ pr }) => failingChecks(pr)), ready: all.filter(({ pr }) => readyToMerge(pr)) }
}

/** How it came to the thread, as the details say it. */
export const howWord: Record<How, string> = { created: 'opened by this thread', branch: "its branch's", lane: 'opened by a child thread', hand: 'attached by you', agent: 'attached by the agent' }

/** What a problem with `gh` means for the user, and how to fix it, on machine `where`. */
export function problemText(problem: GhProblem, where = 'this machine'): string {
  if (problem.kind === 'missing') return `gh isn't installed on ${where}: install it (cli.github.com) and run \`gh auth login\`.`
  if (problem.kind === 'signed-out') return `gh isn't signed in on ${where}: run \`gh auth login\`.`
  return problem.message
}
