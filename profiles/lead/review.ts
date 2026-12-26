// A lane's review on its forge, a GitHub pull request or a Reforge Change, read off threads' facts as their extensions
// keep them (`facts.github.prs`, `facts.reforge.changes`), in one shape; which one is a lane's (`bindReview`); how it's
// said on the board and opened; and the push rule as Lead's prompt and the board say it. Pure, for both halves:
// reviewing.ts keeps each lane's (State.reviews), the board draws them. Tests in test/review.test.ts.
import type { LaneReview, PushGrant, PushRule, ReviewProvider } from './shared.ts'

/** A review as a thread's facts have it, either forge's. `own`: the thread opened it, or its own branch has it. */
export type ReviewFact = {
  provider: ReviewProvider; key: string; repo: string; number: number; url: string; own: boolean
  title?: string
  state?: LaneReview['state']
  checks: LaneReview['checks']; failing: number
  review: LaneReview['review']
  /** Its head branch, and its base where the facts say. */
  branch?: string; base?: string
  error?: string
}

type Loose = Record<string, unknown>
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v)
const textOf = (v: unknown) => typeof v === 'string' && v ? v : undefined
const STATES = ['draft', 'open', 'merged', 'closed'] as const
const CHECKS = ['passing', 'failing', 'pending', 'none'] as const
const REVIEWS = ['approved', 'changes', 'required', 'none'] as const
const oneOf = <T extends string>(all: readonly T[], v: unknown, otherwise?: T) => (all as readonly unknown[]).includes(v) ? v as T : otherwise
/** How a review came to a thread that makes it the thread's own: it opened it, or its branch has it. */
const OWN = new Set(['created', 'branch'])

/** One review of a forge's facts, or none when it isn't one. */
function factOf(provider: ReviewProvider, f: unknown): ReviewFact | undefined {
  if (!isObject(f) || !textOf(f.key) || typeof f.number !== 'number' || !textOf(f.repo)) return undefined
  const error = provider === 'github' ? (isObject(f.error) ? textOf(f.error.message) : undefined) : textOf(f.error)
  const state = oneOf(STATES, f.state)
  const branch = textOf(provider === 'github' ? f.branch : f.head)
  const base = textOf(f.base)
  return {
    provider, key: f.key as string, repo: f.repo as string, number: f.number, url: textOf(f.url) ?? '', own: OWN.has(String(f.how)),
    ...(textOf(f.title) ? { title: f.title as string } : {}), ...(state ? { state } : {}),
    checks: oneOf(CHECKS, f.checks, 'none')!, failing: typeof f.failing === 'number' ? f.failing : 0, review: oneOf(REVIEWS, f.review, 'none')!,
    ...(branch ? { branch } : {}), ...(base ? { base } : {}), ...(error ? { error } : {}),
  }
}

/** A thread's reviews, from its facts (`ThreadInfo.facts`): its pull requests, then its Changes, each as kept. */
export function reviewFactsOf(facts: unknown): ReviewFact[] {
  if (!isObject(facts)) return []
  const list = (v: unknown, key: string) => isObject(v) && Array.isArray(v[key]) ? v[key] as unknown[] : []
  return [
    ...list(facts.github, 'prs').map((f) => factOf('github', f)),
    ...list(facts.reforge, 'changes').map((f) => factOf('reforge', f)),
  ].filter((f): f is ReviewFact => f !== undefined)
}

/** A review as Lead names one (board_plan's `review`): its forge, host and repository where it says, and its number. */
export type ReviewName = { provider?: ReviewProvider; host?: string; repo?: string; number: number }

/**
 * What a name for a review says: a pull request's URL (any host), a Change's (reforge.build, nexthub.sh), a GitHub key
 * (`github.com/owner/repo#12`), `owner/repo#12` (either forge's), or `#12` / `12`. Undefined when it names none.
 */
export function reviewNameOf(text: string): ReviewName | undefined {
  const t = text.trim()
  let m = /^https?:\/\/(?:www\.)?(reforge\.build|nexthub\.sh)\/([\w.-]+)\/([\w.-]+)\/changes\/(\d+)\/?(?:[?#].*)?$/i.exec(t)
  if (m) return { provider: 'reforge', repo: `${m[2]}/${m[3]}`, number: Number(m[4]) }
  m = /^https?:\/\/([\w.-]+(?::\d+)?)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(t)
  if (m) return { provider: 'github', host: m[1]!.toLowerCase(), repo: `${m[2]}/${m[3]}`, number: Number(m[4]) }
  m = /^([\w.-]+\.[\w.-]+(?::\d+)?)\/([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(t)
  if (m) return { provider: 'github', host: m[1]!.toLowerCase(), repo: `${m[2]}/${m[3]}`, number: Number(m[4]) }
  m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(t)
  if (m) return { repo: `${m[1]}/${m[2]}`, number: Number(m[3]) }
  m = /^#?(\d+)$/.exec(t)
  return m ? { number: Number(m[1]) } : undefined
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const hostOf = (f: ReviewFact) => f.provider === 'github' ? f.key.split('/')[0]!.toLowerCase() : undefined
/** Whether a review is the one a name names. */
export const names = (name: ReviewName, f: ReviewFact) =>
  f.number === name.number && (!name.provider || name.provider === f.provider) && (!name.repo || same(name.repo, f.repo)) &&
  (!name.host || name.host === hostOf(f))
/** Each review once (a thread can't have one twice; two threads' lists can). */
const distinct = (facts: ReviewFact[]) => facts.filter((f, i) => facts.findIndex((g) => g.provider === f.provider && same(g.key, f.key)) === i)

/** What binding found: a review, none, or more than one that could be it (`ambiguous`, never a guess). */
export type Bound = { fact: ReviewFact } | { ambiguous: ReviewFact[] } | undefined

/** The review a name names among `facts`: one, none, or ambiguous. */
export function namedIn(facts: ReviewFact[], name: ReviewName): Bound {
  const found = distinct(facts.filter((f) => names(name, f)))
  return found.length === 1 ? { fact: found[0]! } : found.length ? { ambiguous: found } : undefined
}

/**
 * A lane's own review: the one review its thread opened or its branch has (`own`) whose head is the lane's branch.
 * Two such (a closed one and its successor): the one not closed, if that's one. Else none, or ambiguous: never the
 * newest, and never one only its lead follows.
 */
export function ownIn(facts: ReviewFact[], branch: string | undefined): Bound {
  if (!branch) return undefined
  const mine = distinct(facts.filter((f) => f.own && f.branch === branch))
  if (mine.length <= 1) return mine[0] ? { fact: mine[0] } : undefined
  const live = mine.filter((f) => f.state !== 'closed')
  return live.length === 1 ? { fact: live[0]! } : { ambiguous: mine }
}

/** A review fact as a lane's, bound so. */
export function laneReviewOf(f: ReviewFact, bound: LaneReview['bound']): LaneReview {
  return {
    provider: f.provider, key: f.key, repo: f.repo, number: f.number, url: f.url, bound,
    ...(f.title ? { title: f.title } : {}), ...(f.state ? { state: f.state } : {}),
    checks: f.checks, failing: f.failing, review: f.review, ...(f.error ? { unavailable: f.error } : {}),
  }
}

/** A review Lead named that no thread here follows: its number and what's known from its name, unavailable. */
export function unfollowed(name: ReviewName, text: string, why: string): LaneReview {
  const provider = name.provider ?? 'github'
  const repo = name.repo ?? ''
  const key = provider === 'github' && name.host ? `${name.host}/${repo}#${name.number}` : repo ? `${repo}#${name.number}` : `#${name.number}`
  return {
    provider, key, repo, number: name.number, url: /^https?:\/\//.test(text.trim()) ? text.trim() : '', bound: 'lead',
    checks: 'none', failing: 0, review: 'none', unavailable: why,
  }
}

/** A review's name in a word and its number: "PR #12", "Change #7". */
export const reviewName = (r: Pick<LaneReview, 'provider' | 'number'>) => `${r.provider === 'github' ? 'PR' : 'Change'} #${r.number}`

/**
 * A review on a lane's row, in words after its name: how it stands (draft, open, merged, closed), its checks and its
 * verdict; what's unknown said so, never as green. Landed (`landed`), merged elsewhere or not of the lane's work, or newer
 * work since, said first.
 */
export function reviewWords(r: LaneReview): string[] {
  if (r.landed) return [`merged into ${r.landed.base}`, ...(r.newer ? ['newer work not in it'] : [])]
  if (r.elsewhere) return [`merged into ${r.elsewhere}, not the base it's for`]
  if (r.unrelated) return [`merged, but not this lane's work: ${r.unrelated}`]
  if (r.state === 'merged') return [r.unavailable ? `merged, not confirmed: ${r.unavailable}` : 'merged, confirming']
  if (r.state === 'closed') return ['closed, not merged']
  if (!r.state) return [r.unavailable ? `unavailable: ${r.unavailable}` : 'not read yet']
  const checks = r.checks === 'failing' ? `${r.failing || 'some'} failing` : r.checks === 'pending' ? 'checks running' : r.checks === 'passing' ? 'checks pass' : 'no checks'
  const verdict = r.review === 'approved' ? 'approved' : r.review === 'changes' ? 'changes requested' : r.review === 'required' ? 'review required' : undefined
  return [r.state, checks, ...(verdict ? [verdict] : []), ...(r.unavailable ? [`stale: ${r.unavailable}`] : [])]
}

/** Whether a lane waits on its review to land it: bound, not landed, and neither closed nor merged in a way that doesn't. */
export const waitsOnReview = (r: LaneReview) => !r.landed && r.state !== 'closed' && !r.elsewhere && !r.unrelated

/** How a review's line is coloured: landed, needing work (failing, changes, closed), waiting, or unknown. */
export function reviewTone(r: LaneReview): 'landed' | 'problem' | 'waiting' | 'unknown' {
  if (r.landed) return 'landed'
  if (r.elsewhere || r.unrelated || r.state === 'closed' || r.checks === 'failing' || r.review === 'changes') return 'problem'
  return !r.state || r.unavailable ? 'unknown' : 'waiting'
}

/** The pane a review opens in: GitHub's pull-request pane, or Reforge's Change. */
export function reviewPane(r: Pick<LaneReview, 'provider' | 'url' | 'repo' | 'number'>): { kind: string; params: Record<string, string | number> } | undefined {
  if (r.provider === 'github') return r.url ? { kind: 'pull-request', params: { url: r.url } } : undefined
  return r.repo ? { kind: 'reforge-change', params: { repo: r.repo, number: r.number } } : undefined
}

/**
 * The push rule, as Lead's prompt has it: ask before every push, or (the user's grant, given on the board) publish and
 * update its lanes' review branches on one remote, at the URL it was granted for, without asking. Never the base
 * (`base`, the repository's main branch), another remote or URL, a force push, a merge or a release; stricter rules
 * (AGENTS.md, the user) win. A grant whose remote changed since says so, and Lead asks.
 */
export function pushPrompt(rule: PushRule | undefined, base = 'main'): string {
  const asked = 'Their own message asking for one ("push it", "ship", the ship skill) is that ask answered: push then, without asking again.'
  const ask = `Ask the user before every push, and before publishing anything. ${asked}`
  const grant = 'Only the user can let you push without asking, on the board (its ··· menu → Pushing and keys); you can\'t give it yourself.'
  if (!rule?.remote) return `Pushing: no standing permission. ${ask} ${grant}`
  if (!rule.url) return `Pushing: the user let you push review branches to \`${rule.remote}\`, but ${rule.problem ?? 'that remote can\'t be read'}. ${ask} Tell them, so they can grant it again on the board.`
  return `Pushing: the user allows you, without asking each time, to push your lanes' review branches to \`${rule.remote}\` ` +
    `(${rule.url}, its only push URL): publishing a new review branch, opening its pull request or Change, and fast-forward ` +
    `updates to it (review fixes). Not covered, so ask first: pushing ${base} or any branch that isn't a lane's review ` +
    'branch, any other remote or URL (check `git remote get-url --push --all ' + rule.remote + '` first: one URL, that one), ' +
    `force pushes (--force, --force-with-lease, a + refspec), merging, tags and releases. ${asked} Stricter rules (AGENTS.md, the ` +
    'user) win: where they conflict, don\'t push; ask.'
}

/** A remote's URL without what's secret in it: `user:token@`, and a query (`?access_token=…`) or fragment. */
export const withoutSecrets = (url: string) => url.trim().replace(/^([\w+.-]+:\/\/)[^@/]+@/, '$1').replace(/[?#].*$/, '')

/** Where a remote's URL points, short: `github.com/acme/app` for `git@github.com:acme/app.git` or its https URL. */
export const whereTo = (url: string) => withoutSecrets(url).replace(/^[\w+.-]+:\/\//, '').replace(/^[^@/]+@([^:/]+):/, '$1/').replace(/\.git$/, '')

/**
 * The push rule on the board, in a line; `whole`, with what it never covers (the board's rules). A grant whose remote
 * changed since says what changed.
 */
export function pushWords(rule: PushRule | undefined, whole = false): string {
  if (!rule?.remote) return 'Asks before every push.'
  // On the board's line, short (its title and the rules say what changed); in the rules, whole.
  if (!rule.url) return whole ? `Asks before every push: ${rule.problem ?? `${rule.remote} can't be read`}.` : `Asks before every push: ${rule.remote} changed since you allowed it`
  const line = whole ? `Pushes review branches to ${rule.remote} (${whereTo(rule.url)}) without asking.` : `Pushes review branches to ${rule.remote}`
  return whole ? `${line} Never ${rule.base ?? 'main'}, another remote, a force push, a merge or a release.` : line
}

/**
 * The push rule for a grant, against where its remote pushes now (`urls`, `git remote get-url --push --all`, without
 * secrets; undefined: no such remote): granted while that's exactly the one URL pinned, else a problem saying what
 * changed.
 */
export function pushRuleFor(grant: PushGrant | undefined, urls: string[] | undefined): PushRule {
  if (!grant) return {}
  const { remote, url } = grant
  if (!urls?.length) return { remote, problem: `this repository has no remote ${remote} now (granted for ${url})` }
  if (urls.length > 1) return { remote, problem: `${remote} pushes to ${urls.length} URLs now (${urls.join(', ')}), granted for ${url} alone` }
  if (urls[0] !== url) return { remote, problem: `${remote} points to ${urls[0]} now (granted for ${url})` }
  return { remote, url }
}

/** What board_plan's `review` takes to unbind a lane from its review: it lands with lane_land again. */
export const UNBOUND = 'none'
