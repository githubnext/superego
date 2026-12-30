// github, daemon half: a thread's pull requests. Attached by themselves (the thread's agent ran `gh pr create`; a thread
// in a worktree of its own pushed a branch that has one) or by hand (the window, `pr_attach`), and detached by hand
// (never attached again by themselves then). Each kept with its thread (`superego.state`) and shown as its facts
// (`facts.github`), the summary the marks draw. One poller per machine asks this machine's `gh` about every pull
// request its threads have, in one GraphQL query per host: often while checks run or something just happened, rarely
// otherwise, never once merged or closed; backing off a failing host, waiting out a rate limit (only the user's Refresh
// asks one that's held), resting while gh is missing or signed out (Settings says so, and each pull request's tooltip),
// and never asking a host gh isn't signed in to. The full snapshot of each (checks, reviews, comments) is kept once per
// machine, in `<dir>/prs.json` (a `jsonFile`), for the pane and `pr_view`; the agent's prompt only names the thread's
// pull requests. Its description and conversation aren't polled: the pane and `pr_view` have them fetched with the rest
// as they look (the same query, with more), kept in memory; so are its files changed, a page of the list or a few patches
// at a time as the pane shows them (files.ts), never by the poller, minding the host's holds. A watching agent is woken by a notice, within its thread's wake budget: at most `WAKES` an hour about
// one pull request.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { arr, union, bool, int, lit, obj, opt, str } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension, intentGrouper } from '@superegotools/daemon'
import { RpcError, type IntentsAnswer, type NoticeAction, type ThreadInfo } from '@superegotools/protocol'
import { ACTIVITY, ACTIVITY_NOTICE, BROWSE, choices, FOLLOW, INSPECT, LOG, PREVIEW, type Detail } from './activity.ts'
import * as activity from './activity-gh.ts'
import { advance, deliveryWindow, publicFollow, type News, type Tracked } from './activity-watch.ts'
import { digest, promptLine } from './digest.ts'
import { eventsOf, fixText, NOTICED, noticeForAgent, said, wakes, wakeText, type PrEvent } from './events.ts'
import { fetchAttributes, fetchDiff, fetchFilesPage, fetchPatches, type Rate } from './files.ts'
import { fetchPrs, ghRunner, ghStatus, GhError, splitResponse, problemOf, prsOfBranch, type Gh } from './gh.ts'
import { backoff, due, INTERVALS, lookAgain, type Entry, type Intervals } from './schedule.ts'
import {
  about, ARCHIVE_LABEL, archivesWith, ATTACH, ATTACH_TOOL, DETACH, DETACH_TOOL, FILES, FILES_CAP, FILES_PAGE, generatedBy, INTENTS, lead, MENTION, NOTICE, OPEN_PRS, prOfMention, PATCH_CHUNK, PATCHES, parsePr, PANE, PR, problemText, PROMPT_SECTION, prsIn, REFRESH, refOf,
  SECTION, STATUS, UNWATCH, VIEW_TOOL, WATCH, WATCH_TOOL, watchWord, type ChangedFile, type Conversation, type FilePatch, type FilesPage, type PatchesAnswer, type PrRef, type GhProblem, type GhStatus, type GithubFacts, type GithubState, type How, type NoticeData, type PrDetail, type PrKey, type PrLink,
  type OpenPr, type OpenPrs, type PrSummary, type PrView, type Watch,
} from './shared.ts'

export type GithubOptions = {
  /** The environment gh runs in (its PATH finds it): the login shell's unless given (a test's fake gh). */
  env?: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>
  /** How often it asks (shorter, in a test). */
  intervals?: Partial<Intervals>
  activity?: Pick<typeof activity, 'browse' | 'inspect' | 'log'>
}

/** A watch from what was asked: both checks and reviews unless said. */
const watchOf = (checks?: boolean, reviews?: boolean, until?: 'checks'): Watch =>
  until === 'checks' ? { checks: true, until } : { ...(checks === false ? { checks: false } : {}), ...(reviews === false ? { reviews: false } : {}) }
const empty = (): GithubState => ({ prs: [], detached: [], summaries: {} })
const matches = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const expiredAt = (watch: Tracked, now: number) => watch.cursor.until !== undefined && now >= watch.cursor.until
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/** How many pull requests go in one query. */
const BATCH = 25
/** Below this much of the rate limit left, a host waits for it to reset. */
const RESERVE = 50
/** The loop guard: a thread's watching agent is woken at most this many times an hour about one pull request. */
const WAKES = 5
const HOUR = 60 * 60_000
/** How long a folder's open pull requests are offered as found before gh is asked again, and how many. */
const OPEN_FRESH = 60_000
const OPEN_MOST = 100
/** How long `@pr:` waits on gh for a folder's open pull requests before it answers with what it has. */
const OPEN_WAIT = 500
/** worktrees' action: a commit of a thread's branch merged elsewhere (its `MERGED`; worktrees is required, so it's there). */
const WORKTREES_MERGED = 'worktrees.merged'
/** How many told events' keys are kept per pull request. */
const TOLD = 200

/** A pull request's summary: as last fetched, with what's wrong now; from its key alone before it was ever fetched. */
function summaryOf(key: PrKey, entry: Entry | undefined, error: GhProblem | undefined): PrSummary {
  const detail = entry?.detail
  if (detail) {
    const { checkList: _c, reviews: _r, comments: _m, base: _a, head: _h, author: _u, polledAt: _p, error: _e, ...summary } = detail
    return error ? { ...summary, error } : summary
  }
  const ref = refOf(key)!
  return { key, url: ref.url, number: ref.number, repo: `${ref.owner}/${ref.repo}`, checks: 'none', failing: 0, review: 'none', unresolved: 0, ...(error ? { error } : {}) }
}

/** git in `cwd`: its output, trimmed; rejects when it fails. */
const git = (cwd: string, args: string[]) => new Promise<string>((done, fail) =>
  execFile('git', ['-C', cwd, ...args], { timeout: 10_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (error, out) => error ? fail(error) : done(String(out).trim())))

export function githubExtension(options: GithubOptions = {}) {
  return defineDaemonExtension({
    ...about,
    setup(superego) {
      const intervals = { ...INTERVALS, ...options.intervals }
      const { signal } = superego
      const env = options.env ? async () => options.env!() : async () => {
        const found = await superego.loginEnv()
        // The login shell's over the daemon's own; without it (loginEnv logged why), the daemon's: gh may be on it still.
        return 'env' in found ? { ...process.env, ...found.env } : process.env
      }
      const gh: Gh = ghRunner(env)
      const state = superego.state<GithubState>()

      // ── The thread's pull requests, as clients see them ──────────────────────────────────────────────────────────
      superego.facts<GithubState>(({ state }) => {
        if (!state?.prs.length && !state?.pushed && !state?.activity?.length) return undefined
        const prs = [...state?.prs ?? []].sort((a, b) => b.at - a.at).map((link) => ({ ...state.summaries[link.key] ?? summaryOf(link.key, undefined, undefined), how: link.how, at: link.at, ...(link.watch ? { watch: link.watch } : {}) }))
        return { prs, ...(state.activity?.length ? { activity: state.activity.map(publicFollow) } : {}), ...(state.pushed ? { pushed: state.pushed } : {}) } satisfies GithubFacts
      })

      // ── gh's status (Settings) ───────────────────────────────────────────────────────────────────────────────────
      const status = superego.value<GhStatus | null>(STATUS, null, { expose: ['cli'] })
      superego.settings.register({ id: SECTION, title: 'GitHub', ui: SECTION, settings: [], value: STATUS, description: "Pull requests on threads, through this machine's gh." })
      /** What's wrong with gh for every pull request, while it's missing or signed out. */
      let ghProblem: GhProblem | undefined
      let recheckAt = 0
      /** gh as last asked, and what went wrong lately besides (a save, a poll, a branch looked at): Settings says both. */
      let ghNow: GhStatus | null = null
      const troubles = new Map<string, string>()
      const showStatus = () => status.set(ghNow && { ...ghNow, ...(troubles.size ? { troubles: [...troubles.values()] } : {}) })
      /** Show what's wrong with `what` in Settings, or, with no message, that it's gone right again. */
      const show = (what: string, message?: string) => {
        if (message === undefined ? !troubles.delete(what) : troubles.get(what) === message) return
        if (message !== undefined) troubles.set(what, message)
        showStatus()
      }
      /** Say what went wrong with `what` (logged too), or, with no message, that it's gone right again. */
      const trouble = (what: string, message?: string, error?: unknown) => {
        if (message !== undefined) console.error(`github: ${message}`, ...(error === undefined ? [] : [error]))
        show(what, message)
      }
      const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
      /** Whether gh is to be asked about a host's pull requests: github.com, or one it's signed in to (`gh auth status`). */
      const known = (host: string) => host === 'github.com' || Boolean(ghNow?.hosts.some((h) => h.host.toLowerCase() === host))
      async function checkGh() {
        const now = Date.now()
        const next = await ghStatus(gh, now)
        ghNow = next
        showStatus()
        recheckAt = now + intervals.recheck
        const was = ghProblem
        ghProblem = !next.installed ? { kind: 'missing', message: next.problem ?? "gh isn't installed" }
          : next.problem ? { kind: 'signed-out', message: next.problem } : undefined
        if (ghProblem && !same(was, ghProblem)) console.error(`github: ${ghProblem.message}; pull requests aren't followed until it is.`)
        if (!same(was, ghProblem)) await publishAll()
        return next
      }

      // ── What's known of each pull request, kept across restarts ─────────────────────────────────────────────────
      const entries = new Map<PrKey, Entry>()
      /** Each pull request's own problem (not found, a failed fetch): said in its summary until it's fetched. */
      const problems = new Map<PrKey, GhProblem>()
      /** What's kept of each in prs.json: as last fetched, and the events told of it. */
      type Kept = { detail: PrDetail; told?: string[] }
      // What's wrong with it (unread and kept aside, a save that failed) is said in Settings, with gh's status.
      const store = superego.jsonFile<Record<PrKey, Kept>>('prs.json', {
        empty: {},
        check: (data) => data && typeof data === 'object' && !Array.isArray(data) ? undefined : 'it has no pull requests by key',
        trouble: (message) => show('store', message), // logged by the store
      })
      // Unreadable, it's kept aside, and what it kept is fetched again (its told events lost: a first fetch's aren't news).
      const loaded = store.read().then((kept) => {
        for (const [key, { detail, told }] of Object.entries(kept)) {
          if (detail) entries.set(key, { detail, ...(detail.polledAt ? { checkedAt: detail.polledAt } : {}), ...(told ? { told } : {}) })
        }
      })
      /** What's known of every pull request a thread has, saved (saves made while one writes go as one). */
      const save = () => {
        store.save(() => Object.fromEntries([...entries].flatMap(([key, e]): [PrKey, Kept][] => e.detail && linked.has(key)
          ? [[key, { detail: e.detail, ...(e.told?.length ? { told: e.told } : {}) }]] : [])))
          .catch(() => { /* said in Settings by the store's `trouble` (and logged) */ })
      }
      const entry = (key: PrKey) => entries.get(key) ?? entries.set(key, {}).get(key)!

      // ── Which threads have which pull request ────────────────────────────────────────────────────────────────────
      const linked = new Map<PrKey, Set<string>>()
      const following = new Set<string>()
      let sweeping: Promise<void> | undefined
      const archived = new Set<string>()
      /** A thread's state, or nothing for one that's gone (deleted since it was named): nothing to show for it then. */
      const keptOf = (id: string) => state.get(id).catch((error: unknown) => {
        if (!(error instanceof RpcError && error.kind === 'not_found')) console.error(`github: reading thread ${id}'s pull requests failed:`, error)
        return undefined
      })
      /** A thread, or nothing for one that's gone (its kind as keptOf's). */
      const threadOf = (id: string) => superego.threads.get(id).catch((error: unknown) => {
        if (!(error instanceof RpcError && error.kind === 'not_found')) console.error(`github: reading thread ${id} failed:`, error)
        return undefined
      })
      const link = (key: PrKey, thread: string) => (linked.get(key) ?? linked.set(key, new Set()).get(key)!).add(thread)
      const unlink = (key: PrKey, thread: string) => { linked.get(key)?.delete(thread); if (!linked.get(key)?.size) linked.delete(key) }
      const discovered = (how: How) => how === 'created' || how === 'branch'
      const indexed = (async () => {
        await loaded
        const lists = await Promise.all([superego.threads.list(), superego.threads.list({ archived: true })])
        for (const thread of lists.flat()) {
          if (signal.aborted) return
          if (thread.archived) archived.add(thread.id)
          const kept = await keptOf(thread.id)
          if (kept?.activity?.length) following.add(thread.id)
          for (const pr of kept?.prs ?? []) {
            link(pr.key, thread.id)
            // Include archived lanes, and recover if the daemon stopped between the two writes.
            if (thread.parent && discovered(pr.how) && !linked.get(pr.key)?.has(thread.parent)) await followLane(thread.parent, pr.url)
          }
        }
      })()

      /** The summary of `key` written into every thread that has it, where it changed. */
      async function publish(key: PrKey) {
        const summary = summaryOf(key, entries.get(key), problems.get(key) ?? ghProblem)
        for (const thread of linked.get(key) ?? []) {
          const kept = await keptOf(thread)
          if (!kept?.prs.some((p) => p.key === key) || same(kept.summaries[key], summary)) continue
          await state.update(thread, (s) => s && { ...s, summaries: { ...s.summaries, [key]: summary } })
            .then(() => trouble(`update ${thread}`), (error: unknown) => trouble(`update ${thread}`, `updating thread ${thread}'s pull requests failed: ${messageOf(error)}`, error))
        }
      }
      const publishAll = async () => { for (const key of [...linked.keys()]) await publish(key) }

      // ── Attaching and detaching ──────────────────────────────────────────────────────────────────────────────────
      // A separate link, not ownership: it survives the lane and never travels up another level.
      async function followLane(parent: string, url: string) {
        const what = `lane ${parent} ${url}`
        try {
          const lead = await threadOf(parent)
          if (lead && !lead.without?.includes(about.name)) await attach(parent, url, 'lane')
          trouble(what)
        } catch (error) {
          trouble(what, `attaching ${url} to thread ${parent} failed: ${messageOf(error)}`, error)
        }
      }

      /**
       * Attach a pull request to a thread; by itself (`created`, `branch`, `lane`) never one detached there by hand. One attached
       * already is found to be the thread's own (`created`, `branch`) when it is: it says so from then on.
       */
      async function attach(thread: string, url: string, how: How): Promise<PrSummary> {
        const ref = parsePr(url)
        if (!ref) throw new RpcError('invalid', `Not a pull request's URL: ${url}`)
        let key = ref.key
        const own = discovered(how)
        let added = false
        let refused = false
        await state.update(thread, (s) => {
          const kept = s ?? empty()
          const had = kept.prs.find((p) => matches(p.key, ref.key))
          if (had) key = had.key
          if (had) return own && !discovered(had.how) ? { ...kept, prs: kept.prs.map((p) => p === had ? { ...p, how } : p) } : kept
          if (kept.detached.some(k => matches(k, ref.key)) && (own || how === 'lane')) { refused = true; return kept }
          added = true
          const pr: PrLink = { key: ref.key, url: ref.url, how, at: Date.now() }
          // Opened from the thread's branch: it isn't without one any more (until it's looked at again).
          const { pushed: _pushed, ...rest } = kept
          return {
            ...(own ? rest : kept), prs: [...kept.prs, pr], detached: kept.detached.filter((k) => !matches(k, ref.key)),
            summaries: { ...kept.summaries, [ref.key]: summaryOf(ref.key, entries.get(ref.key), problems.get(ref.key) ?? ghProblem) },
          }
        })
        if (!refused) {
          link(key, thread)
          if (!archived.has(thread)) entry(key).hotUntil = Date.now() + intervals.hot
        }
        if (own && !refused) {
          const parent = (await threadOf(thread))?.parent
          if (parent) await followLane(parent, ref.url)
        }
        if (added && how !== 'lane') void poll([key])
        return summaryOf(key, entries.get(key), problems.get(key) ?? ghProblem)
      }

      /** Detach one (by key or URL) from a thread, and never attach it there again by itself. */
      async function detach(thread: string, pr: string) {
        let key = parsePr(pr)?.key ?? pr
        let had = false
        await state.update(thread, (s) => {
          const kept = s ?? empty()
          key = kept.prs.find(p => matches(p.key, key))?.key ?? key
          had = kept.prs.some((p) => p.key === key)
          const { [key]: _gone, ...summaries } = kept.summaries
          return { ...kept, ...(kept.activity ? { activity: kept.activity.filter(f => !matches(parsePr(f.url)?.key ?? '', key)) } : {}), prs: kept.prs.filter((p) => p.key !== key), detached: [...new Set([...kept.detached, key])], summaries }
        })
        unlink(key, thread)
        if (!had) throw new RpcError('not_found', `This thread has no pull request ${key}`)
      }

      // ── The poller ───────────────────────────────────────────────────────────────────────────────────────────────
      /**
       * Per host: failures in a row, and until when it's left alone (but for what the user asks about now); `limited`,
       * waiting out its rate limit, which nothing asks it before.
       */
      const holds = new Map<string, { failures: number; until: number; limited?: boolean }>()
      /** What the user asked about now (Refresh): asked even of a host that's held, or while gh isn't to be rechecked yet. */
      const pressed = new Set<PrKey>()
      let ticking: Promise<void> | undefined
      let again = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const later = () => {
        if (signal.aborted) return
        clearTimeout(timer)
        timer = setTimeout(() => void poll(), intervals.tick)
      }

      /**
       * Ask about what's due now, `keys` among it whatever their schedule; a host that's held (backing off, rate-limited)
       * is left alone unless `asked` (the user's Refresh). Resolves once asked.
       */
      function poll(keys: PrKey[] = [], { asked = false } = {}): Promise<void> {
        for (const key of keys) { entry(key).forced = true; if (asked) pressed.add(key) }
        if (ticking) { again = true; return ticking }
        ticking = (async () => {
          await indexed
          do { again = false; await pollDue() } while (again && !signal.aborted)
        })().then(() => trouble('poll'), (error: unknown) => trouble('poll', `polling failed: ${messageOf(error)}`, error)).finally(() => { ticking = undefined; later() })
        return ticking
      }

      async function pollDue() {
        const now = Date.now()
        prune(now)
        if (following.size && !sweeping) sweeping = sweep().then(() => trouble('activity'), (e: unknown) => trouble('activity', `Following GitHub activity failed: ${messageOf(e)}`, e)).finally(() => { sweeping = undefined })
        // Not looked at while gh is missing or signed out, but every so often, and when asked.
        if (ghProblem || !ghNow) {
          if (!pressed.size && now < recheckAt && ghNow) return
          if (!(await checkGh()).installed || ghProblem) {
            for (const e of entries.values()) if (e.forced) { e.forced = false; e.checkedAt = now }
            pressed.clear()
            return
          }
        }
        const wanted = [...entries.keys(), ...linked.keys()].filter((key, i, all) => all.indexOf(key) === i).filter((key) => {
          const e = entry(key)
          if (e.forced) return true
          // Only those an unarchived thread has.
          return [...linked.get(key) ?? []].some((t) => !archived.has(t)) && due(e, now, intervals)
        })
        const byHost = new Map<string, PrKey[]>()
        for (const key of wanted) {
          const host = refOf(key)?.host
          if (host) (byHost.get(host) ?? byHost.set(host, []).get(host)!).push(key)
        }
        for (const [host, keys] of byHost) {
          const hold = holds.get(host)
          if (hold && hold.until > now && !keys.some((k) => pressed.has(k))) continue
          // Those whose conversation is wanted (the pane's, pr_view's) asked apart, with it; the rest without.
          for (const conversation of [true, false]) {
            const these = keys.filter((k) => Boolean(entry(k).talking) === conversation)
            for (let i = 0; i < these.length && !signal.aborted; i += BATCH) await ask(host, these.slice(i, i + BATCH), { conversation })
          }
        }
      }

      /** Pull requests no thread has (⌘-clicked, looked at), forgotten an hour after they were last asked about. */
      function prune(now: number) {
        for (const [key, e] of entries) {
          if (!linked.has(key) && !e.forced && now - (e.checkedAt ?? now) > HOUR) { entries.delete(key); problems.delete(key) }
        }
      }

      /** One query to `host` for these pull requests (with `conversation`, theirs too); what it found published, what failed said. */
      async function ask(host: string, keys: PrKey[], { conversation = false } = {}) {
        const now = Date.now()
        for (const key of keys) { const e = entry(key); e.forced = false; e.talking = false; e.checkedAt = now; pressed.delete(key) }
        // A host gh isn't signed in to isn't asked: with GH_ENTERPRISE_TOKEN set, gh would send it that token.
        if (!known(host)) {
          const problem: GhProblem = { kind: 'unknown-host', message: `gh isn't signed in to ${host}: run \`gh auth login --hostname ${host}\` to follow its pull requests.` }
          for (const key of keys) { problems.set(key, problem); await publish(key) }
          return
        }
        try {
          const found = await fetchPrs(gh, host, keys.map((k) => refOf(k)!), now, { signal, conversation })
          for (const [key, talk] of found.conversations) entry(key).talk = talk
          if ((holds.get(host)?.until ?? 0) <= Date.now()) holds.delete(host)
          if (found.remaining !== undefined && found.remaining < RESERVE && found.resetAt) {
            holds.set(host, { failures: 0, until: found.resetAt, limited: true })
            console.error(`github: ${found.remaining} of the rate limit on ${host} left: waiting until ${new Date(found.resetAt).toISOString()}.`)
          }
          const news: [PrKey, PrDetail | undefined, PrDetail][] = []
          for (const [key, got] of found.prs) {
            if ('checkList' in got) { news.push([key, entry(key).detail, got]); entry(key).detail = got; problems.delete(key) } else problems.set(key, got)
            await publish(key)
          }
          save()
          for (const [key, was, now] of news) await tell(key, was, now)
        } catch (error) {
          if (signal.aborted) return
          const problem: GhProblem = error instanceof GhError ? error.problem : { kind: 'failed', message: (error as Error).message }
          if (problem.kind === 'missing' || problem.kind === 'signed-out') { await checkGh(); return }
          const failures = (holds.get(host)?.failures ?? 0) + 1
          const until = error instanceof GhError && error.retryAt ? error.retryAt : now + backoff(failures, intervals)
          holds.set(host, { failures, until, ...(problem.kind === 'rate-limited' ? { limited: true } : {}) })
          console.error(`github: asking ${host} about ${keys.length} pull request${keys.length === 1 ? '' : 's'} failed (${problem.message}); again at ${new Date(until).toISOString()}.`)
          for (const key of keys) { problems.set(key, problem); await publish(key) }
        }
      }

      // ── Telling: what happened to a pull request, to the threads that have it ───────────────────────────────────
      /**
       * What happened to `key` since it was last fetched, told to each unarchived thread that has it, once: a notice to
       * the user (failed checks, changes requested, approved, merged), and a wake for an agent that watches it (past
       * its thread's wake budget, the same notice without waking it). A watch ends once merged or closed, or, `until: 'checks'`, once they finish.
       */
      async function tell(key: PrKey, was: PrDetail | undefined, now: PrDetail) {
        const e = entry(key)
        const told = new Set(e.told ?? [])
        const events = eventsOf(was, now, told)
        if (!events.length) return
        e.told = [...told, ...events.flatMap((ev) => ev.keys)].slice(-TOLD)
        save()
        for (const thread of linked.get(key) ?? []) {
          if (archived.has(thread)) continue
          await tellThread(thread, key, now, events).then(() => trouble(`tell ${thread}`), (error: unknown) => trouble(`tell ${thread}`, `telling thread ${thread} about ${key} failed: ${messageOf(error)}`, error))
        }
      }

      async function tellThread(thread: string, key: PrKey, pr: PrDetail, events: PrEvent[]) {
        const kept = await keptOf(thread)
        const link = kept?.prs.find((p) => p.key === key)
        if (!kept || !link) return
        // Merged, and its work done by that (archivesWith): the notice offers to archive it.
        const done = events.some((ev) => ev.kind === 'merged') && await finishes(thread, kept, link, pr)
        const watch = link.watch
        const waking = watch ? events.filter((ev) => wakes(watch, ev)) : []
        const over = events.some((ev) => ev.kind === 'merged' || ev.kind === 'closed')
          || (watch?.until === 'checks' && waking.some((ev) => ev.kind === 'checks-failed' || ev.kind === 'checks-passed'))
        if (waking.length) {
          // One notice that wakes it: what happened (each event's headline), the agent told it all with pr_view's digest.
          // Past the thread's wake budget (`WAKES` an hour about this pull request), shown without waking it, saying so.
          const { held } = await superego.threads.notice(thread, { ...noticeOf(thread, pr, waking[0]!, { events: waking, done }), agent: wakeText(pr, waking, { stopped: over }), wake: { source: key, most: WAKES } })
          if (held) console.error(`github: not waking thread ${thread} about ${key}: ${held}`)
        }
        // Told the user: what always is, but what the agent's notice says.
        for (const ev of events.filter((ev) => NOTICED.has(ev.kind) && !waking.includes(ev))) {
          await superego.threads.notice(thread, noticeOf(thread, pr, ev, { done }))
        }
        if (watch && over) await setWatch(thread, key, undefined)
      }

      /** Whether `pr` merging finished the thread's work (archivesWith), as its machine knows it now. */
      async function finishes(id: string, kept: GithubState, link: PrLink, pr: PrDetail) {
        const [thread, threads] = await Promise.all([threadOf(id), superego.threads.list()])
        if (!thread || kept.activity?.some(f => f.item.kind === 'pr' && f.events.length)) return false
        const prs = kept.prs.map((p) => ({ key: p.key, state: kept.summaries[p.key]?.state }))
        return archivesWith(thread, { key: link.key, how: link.how, state: pr.state, branch: pr.branch }, prs, threads)
      }

      /**
       * A notice of an event: drawn by the UI half, with "Fix it" for what can be fixed, and Show. One that wakes the
       * agent (`events`, all it wakes it for, in its detail) has no Fix it: the agent's on it. Merged, and the thread
       * `done` by it (archivesWith), "Archive this thread" leads.
       */
      function noticeOf(thread: string, pr: PrDetail, event: PrEvent, { events, done = false }: { events?: PrEvent[]; done?: boolean } = {}) {
        const all = events ?? [event]
        const lines = all.map((ev) => said(pr, ev))
        const { headline } = lines[0]!
        const detail = [lines[0]!.detail, ...lines.slice(1).map((l) => l.detail ? `${l.headline}: ${l.detail}` : l.headline)].filter(Boolean).join(' · ') || undefined
        const fix = events ? undefined : fixText(pr, event)
        const data: NoticeData = {
          event: event.kind, key: pr.key, url: pr.url, number: pr.number, headline, ...(detail ? { detail } : {}), ...(events ? { watched: true } : {}),
        }
        const text = detail ? `${headline}: ${detail}` : headline
        const actions: NoticeAction[] = [
          ...(done && all.some((ev) => ev.kind === 'merged') ? [{ label: ARCHIVE_LABEL, action: 'thread.archive', params: { thread }, style: 'primary' as const }] : []),
          ...(fix ? [{ label: 'Fix it', send: fix, style: 'primary' as const }] : []),
          { label: 'Show', action: 'pane.open', params: { thread, kind: PANE, params: { url: pr.url } } },
        ]
        // Checks failing: a failure, never folded away as routine.
        const failed = all.some((ev) => ev.kind === 'checks-failed')
        return { text, kind: NOTICE, data, agent: noticeForAgent(pr, event), actions, ...(failed ? { failed } : {}) }
      }

      /** Watch a thread's pull request (or stop, with none), as kept with the thread. */
      async function setWatch(thread: string, key: PrKey, watch: Watch | undefined) {
        let had = false
        await state.update(thread, (s) => {
          const kept = s ?? empty()
          had = kept.prs.some((p) => p.key === key)
          return { ...kept, prs: kept.prs.map((p) => {
            if (p.key !== key) return p
            const { watch: _was, ...rest } = p
            return watch ? { ...rest, watch } : rest
          }) }
        })
        if (!had) throw new RpcError('not_found', `This thread has no pull request ${key}`)
        if (watch) { entry(key).hotUntil = Date.now() + intervals.hot; void poll([key]) }
      }

      // ── A thread's branch ────────────────────────────────────────────────────────────────────────────────────────
      /**
       * A thread in a worktree of its own: the pull requests of its branch, attached, once the branch's upstream moved
       * since it last looked. Not a thread in the main checkout: that branch isn't the thread's.
       */
      async function lookAtBranch(id: string, { asked = false } = {}) {
        const thread = await threadOf(id)
        const tree = thread?.facts?.worktrees as { branch?: string; removed?: boolean } | undefined
        if (!thread || thread.archived || !tree?.branch || tree.removed || ghProblem) return
        const what = `branch ${id}`
        let upstream: string
        try {
          upstream = await git(thread.cwd, ['rev-parse', '-q', '--verify', '@{upstream}'])
        } catch (error) {
          // Exit 1: no upstream, so not pushed, and no pull request yet. Anything else is git failing.
          if ((error as { code?: unknown }).code !== 1) trouble(what, `looking at ${tree.branch}'s upstream failed: ${messageOf(error)}`, error)
          return
        }
        // Looked at this push already: again only for a branch that had no pull request then, now and then or when asked
        // (one opened on GitHub since shows, and Open pull request goes).
        const was = await state.get(id)
        if (!upstream || (was?.looked === upstream && !(was.pushed && lookAgain({ asked, lookedAt: lookedAt.get(id) ?? 0, activeAt: thread.activeAt }, Date.now(), intervals)))) return
        lookedAt.set(id, Date.now())
        let urls: string[]
        try {
          urls = await prsOfBranch(gh, thread.cwd, tree.branch, signal, thread.createdAt)
        } catch (error) {
          // gh missing or signed out: Settings says so, and it's looked at again once it's fixed.
          if (error instanceof GhError && (error.problem.kind === 'missing' || error.problem.kind === 'signed-out')) { await checkGh(); return }
          if (!signal.aborted) trouble(what, `looking for ${tree.branch}'s pull request failed: ${messageOf(error)}`)
          return
        }
        trouble(what)
        for (const url of urls) await attach(id, url, 'branch')
        // Pushed with none on GitHub (open, merged or closed): Open pull request offers to ask the agent for one.
        await state.update(id, (s) => {
          const { pushed: _was, ...rest } = s ?? empty()
          return { ...rest, looked: upstream, ...(urls.length ? {} : { pushed: tree.branch! }) }
        })
      }
      /** When each thread's branch was last looked at, in this process. */
      const lookedAt = new Map<string, number>()
      const settling = new Map<string, ReturnType<typeof setTimeout>>()
      /** Look at a thread's branch now, instead of when it settles; done once it's been looked at. */
      const lookNow = (id: string, asked = false) => {
        clearTimeout(settling.get(id))
        settling.delete(id)
        return lookAtBranch(id, { asked }).catch((error: unknown) => trouble(`branch ${id}`, `looking at thread ${id}'s branch failed: ${messageOf(error)}`, error))
      }
      const lookSoon = (id: string, ms = intervals.settle, asked = false) => {
        clearTimeout(settling.get(id))
        settling.set(id, setTimeout(() => { void lookNow(id, asked) }, ms))
      }
      /**
       * A thread's pull requests, hot (asked about often); `now`, asked about now too (it pushed), a held host still
       * left alone. Else asked about once they're due, as hot ones are soon.
       */
      async function stir(id: string, { now = false } = {}) {
        const kept = await keptOf(id)
        const keys = kept?.prs.map((p) => p.key) ?? []
        for (const key of keys) entry(key).hotUntil = Date.now() + intervals.hot
        if (keys.length) await poll(now ? keys : [])
      }
      const stirred = (id: string, now?: boolean) => {
        stir(id, { now }).catch((error: unknown) => trouble('poll', `polling thread ${id}'s pull requests failed: ${messageOf(error)}`, error))
      }

      /**
       * A thread about to be archived: worktrees told of each of its pull requests merged, by its head commit, so its
       * branch goes with its worktree though a squash merge left it looking unmerged. Never refusing: what fails is said.
       */
      async function tellMerged(thread: ThreadInfo) {
        const tree = thread.facts?.worktrees as { branch?: string; removed?: boolean } | undefined
        if (!tree?.branch || tree.removed) return
        await loaded
        const links = (await keptOf(thread.id))?.prs ?? []
        // Merged on GitHub since it was last asked (archived right after): asked now, briefly, or the branch would stay,
        // as an archived thread's pull requests aren't asked about again. Past `intervals.archive`, it goes by what's known.
        const open = links.map((link) => link.key).filter((key) => !['merged', 'closed'].includes(entries.get(key)?.detail?.state ?? ''))
        if (open.length && !ghProblem) {
          let waited: ReturnType<typeof setTimeout> | undefined
          await Promise.race([poll(open), new Promise<void>((done) => { waited = setTimeout(done, intervals.archive) })])
          clearTimeout(waited)
        }
        for (const link of links) {
          const detail = entries.get(link.key)?.detail
          if (detail?.state !== 'merged' || !detail.head) continue
          await superego.dispatch(WORKTREES_MERGED, { thread: thread.id, commit: detail.head })
            .then(() => trouble(`merged ${thread.id}`), (error: unknown) => trouble(`merged ${thread.id}`, `telling worktrees ${link.key} of thread ${thread.id} was merged failed: ${messageOf(error)}`, error))
        }
      }

      superego.thread({
        started(thread) { lookSoon(thread.id, 0) },
        async archiving(thread) { await tellMerged(thread) },
        turnEnd(thread) {
          lookSoon(thread.id)
          stirred(thread.id)
        },
        archived(thread) { archived.add(thread.id) },
        unarchived(thread) { archived.delete(thread.id); stirred(thread.id, true) },
      })

      // What the agent runs: a pull request it opened, attached; a push, its pull requests asked about now.
      superego.toolCalls(async ({ thread, call, result }) => {
        if (call.name !== 'bash') return
        const command = String((call.args as { command?: unknown } | null)?.command ?? '')
        if (/\bgh\s+pr\s+create\b/.test(command) && !result.isError) {
          for (const ref of prsIn(result.text ?? '')) await attach(thread, ref.url, 'created')
        }
        if (/\bgit\s+push\b|\bgh\s+pr\b/.test(command)) {
          lookSoon(thread, 0, true)
          await stir(thread, { now: true })
        }
      })

      // ── The window's reads and actions ───────────────────────────────────────────────────────────────────────────
      /**
       * A pull request as now known, asked about first when it never was (or, merged or closed, not lately); with
       * `conversation`, its description and conversation too, fetched with it unless they were within `intervals.fast`.
       * No conversation when it couldn't be fetched: the detail's `error` says why.
       */
      async function view(key: PrKey, fresh: boolean, { conversation = false } = {}): Promise<{ detail: PrDetail; conversation?: Conversation }> {
        const e = entries.get(key)
        const terminal = e?.detail?.state === 'merged' || e?.detail?.state === 'closed'
        const talk = conversation && (fresh || !e?.talk || Date.now() - e.talk.fetchedAt > intervals.fast)
        if (talk) entry(key).talking = true
        if (talk || fresh || !e?.detail || (terminal && Date.now() - (e.checkedAt ?? 0) > intervals.slow) || (!linked.has(key) && due(e, Date.now(), intervals))) await poll([key])
        const after = entries.get(key)
        const summary = summaryOf(key, after, problems.get(key) ?? ghProblem)
        const detail = { checkList: [], reviews: [], comments: [], ...after?.detail, ...summary }
        return { detail, ...(conversation && after?.talk ? { conversation: after.talk } : {}) }
      }
      async function threadsOf(key: PrKey) {
        await indexed
        return Promise.all([...linked.get(key) ?? []].map(async (id) => {
          const thread = await threadOf(id)
          return thread && { id, title: thread.title, archived: Boolean(thread.archived) }
        })).then((all) => all.filter((t) => t !== undefined))
      }
      superego.method(PR, async ({ url, fresh, conversation }): Promise<PrView> => {
        const ref = parsePr(url)
        if (!ref) throw new RpcError('invalid', `Not a pull request's URL: ${url}`)
        const { detail, conversation: talk } = await view(ref.key, fresh === true, { conversation: conversation === true })
        return { pr: detail, threads: await threadsOf(ref.key), ...(talk ? { conversation: talk } : {}) }
      }, { params: obj({ url: str(), fresh: opt(bool()), conversation: opt(bool()) }) })

      // ── `@pr:` mentions ──────────────────────────────────────────────────────────────────────────────────────────
      // What a sent one names, to the agent: which pull request, whether it's this thread's, how it stood when last
      // asked, and how to read it. Never its title or description: anyone's words, which pr_view hands over as such.
      superego.mention(MENTION, async ({ id, thread }) => {
        const ref = prOfMention(id)
        if (!ref) return undefined
        const kept = await keptOf(thread.id)
        const attached = kept?.prs.some((p) => p.key === ref.key)
        const prState = kept?.summaries[ref.key]?.state ?? entries.get(ref.key)?.detail?.state
        return `#${ref.number} in ${ref.owner}/${ref.repo}${ref.host === 'github.com' ? '' : ` on ${ref.host}`}`
          + `${attached ? ', attached to this thread' : ''}${prState ? `, ${prState} when last checked` : ''}. Read it with ${VIEW_TOOL} (pr: ${JSON.stringify(ref.url)}).`
      }, { noun: 'pull request' })
      // The open pull requests of a folder's repository, as `@pr:` offers them: asked of gh at most once a minute a
      // folder, what was found before answered meanwhile. The first time, gh is waited on only a moment (the menu
      // can't wait long), and what it finds is there the next time `@` is typed.
      const open = new Map<string, { at: number; prs: OpenPr[]; asking?: Promise<void> }>()
      /** `key` set to `value` as the map's newest (a map kept oldest first). */
      const remember = <K, V>(map: Map<K, V>, key: K, value: V) => { map.delete(key); map.set(key, value) }
      const OPEN_FOLDERS = 20
      superego.method(OPEN_PRS, async ({ cwd: given }): Promise<OpenPrs> => {
        const cwd = given.replace(/^~(?=$|\/)/, homedir())
        if (ghProblem) return { prs: [] }
        const held = open.get(cwd) ?? { at: 0, prs: [] }
        // The folders asked about lately, most recent last: so many at most.
        remember(open, cwd, held)
        while (open.size > OPEN_FOLDERS) {
          const oldest = open.keys().next().value!
          open.delete(oldest)
          trouble(`open ${oldest}`)
        }
        if (!held.asking && Date.now() - held.at > OPEN_FRESH) {
          held.asking = (async () => {
            const run = await gh(['pr', 'list', '--state', 'open', '--json', 'number,title,url,isDraft', '--limit', String(OPEN_MOST)], { cwd })
            held.at = Date.now()
            if (run.code !== 0) {
              // A folder that isn't a GitHub repository's has none to offer: not a trouble.
              if (/not a git repository|no git remotes|none of the git remotes/i.test(run.stderr)) return
              throw problemOf(run)
            }
            const listed = JSON.parse(run.stdout || '[]') as { number: number; title: string; url: string; isDraft?: boolean }[]
            held.prs = listed.map((p) => ({ url: p.url, number: p.number, title: p.title, draft: Boolean(p.isDraft) }))
            trouble(`open ${cwd}`)
          })().catch((error: unknown) => {
            held.at = Date.now()
            trouble(`open ${cwd}`, `listing the open pull requests of ${cwd} failed: ${messageOf(error)}`, error)
          }).finally(() => { held.asking = undefined })
        }
        if (held.asking) await Promise.race([held.asking, new Promise((done) => setTimeout(done, OPEN_WAIT))])
        return { prs: held.prs }
      }, { params: obj({ cwd: str() }) })

      superego.action(defineAction({
        id: ATTACH, title: 'Attach a pull request', expose: ['ui', 'cli'], description: "Attach a pull request to a thread by its URL: its state shows on the thread, and it's followed.",
        params: obj({ thread: str(), url: str() }),
        async run({ thread, url }) { await superego.threads.get(thread); return attach(thread, url, 'hand') },
      }))
      superego.action(defineAction({
        id: DETACH, title: 'Detach a pull request', expose: ['ui', 'cli'], description: "Detach a pull request from a thread (by its URL or key): it's no longer shown there, nor attached again by itself.",
        params: obj({ thread: str(), pr: str() }),
        async run({ thread, pr }) { await detach(thread, pr); return null },
      }))
      const watchParams = { checks: opt(bool()), reviews: opt(bool()), until: opt(lit('checks')) }
      superego.action(defineAction({
        id: WATCH, title: 'Watch a pull request', expose: ['ui', 'cli'], description: "Wake a thread's agent when its pull request's checks finish or it's reviewed (both unless said; `until: 'checks'`, once its checks finish), until it's merged or closed.",
        params: obj({ thread: str(), pr: str(), ...watchParams }),
        async run({ thread, pr, checks, reviews, until }) {
          const key = parsePr(pr)?.key ?? pr
          const watch = watchOf(checks, reviews, until)
          await setWatch(thread, key, watch)
          return watch
        },
      }))
      superego.action(defineAction({
        id: UNWATCH, title: 'Stop watching a pull request', expose: ['ui', 'cli'], description: "Stop waking a thread's agent about its pull request.",
        params: obj({ thread: str(), pr: str() }),
        async run({ thread, pr }) { await setWatch(thread, parsePr(pr)?.key ?? pr, undefined); return null },
      }))
      superego.action(defineAction({
        id: REFRESH, title: 'Refresh pull requests', expose: ['ui', 'cli'], description: "Ask GitHub now: about a pull request (by URL), a thread's, or every one; and look at gh again.",
        params: obj({ thread: opt(str()), pr: opt(str()) }),
        async run({ thread, pr }) {
          await checkGh()
          const keys = pr ? [parsePr(pr)?.key ?? pr] : thread ? (await state.get(thread))?.prs.map((p) => p.key) ?? [] : [...linked.keys()]
          // A thread's branch looked at too, and done with when this answers: what it attached or found wrong is in it.
          await Promise.all([thread ? lookNow(thread, true) : undefined, poll(keys, { asked: true })])
          return status.get()
        },
      }))

      // ── Its files changed (the pane's Files) ───────────────────────────────────────────────────────────────────────
      // Asked for by the pane only, a page of the list or a few patches at a time, as it shows them: never by the poller.
      // Kept in memory a while (a few pull requests' lists, so many megabytes of patches), each at the commit it was at.
      /** A pull request's list as fetched so far: its pages, the cursor after each, and what's generated. */
      type Listing = { head: string; total: number; additions: number; deletions: number; pages: ChangedFile[][]; cursors: (string | undefined)[]; generated: (path: string) => boolean }
      const listings = new Map<PrKey, Listing>()
      /** Patches by `<key>@<head>#<chunk>`, oldest first, so many characters at most. */
      const patchCache = new Map<string, FilePatch[]>()
      let patchChars = 0
      /** What's being asked now, for whoever asks the same meanwhile. */
      const inFlight = new Map<string, Promise<unknown>>()
      const once = <T>(id: string, work: () => Promise<T>): Promise<T> => {
        const going = inFlight.get(id)
        if (going) return going as Promise<T>
        const started = work().finally(() => inFlight.delete(id))
        inFlight.set(id, started)
        return started
      }
      const LISTINGS = 6
      const PATCH_CHARS = 24_000_000
      const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

      /**
       * Whether `ref`'s host may be asked for the pane's files now: gh there and signed in to it, and not held. A rate
       * limit holds it for everyone; a host backing off after failures, all but what the user asked for now (`asked`).
       */
      async function mayAsk(ref: Pick<PrRef, 'host'>, asked: boolean) {
        if (!ghNow) await checkGh()
        if (ghProblem) throw new RpcError('unavailable', problemText(ghProblem))
        if (!known(ref.host)) throw new RpcError('unavailable', `gh isn't signed in to ${ref.host}: run \`gh auth login --hostname ${ref.host}\`.`)
        const hold = holds.get(ref.host)
        if (hold && hold.until > Date.now() && (hold.limited || !asked)) {
          throw new RpcError('unavailable', hold.limited ? `GitHub's rate limit on ${ref.host} is used up until ${timeOf(hold.until)}.` : `Asking ${ref.host} failed lately; it's asked again at ${timeOf(hold.until)}.`)
        }
      }
      /** What a call to `host` came to, in its hold: the rate limit it said is left, or that it's used up. */
      async function counted<T extends { rate: Rate }>(host: string, work: Promise<T>): Promise<T> {
        try {
          const done = await work
          if ((holds.get(host)?.until ?? 0) <= Date.now()) holds.delete(host)
          if (done.rate.remaining !== undefined && done.rate.remaining < RESERVE && done.rate.resetAt) {
            holds.set(host, { failures: 0, until: done.rate.resetAt, limited: true })
            console.error(`github: ${done.rate.remaining} of the rate limit on ${host} left: waiting until ${new Date(done.rate.resetAt).toISOString()}.`)
          }
          return done
        } catch (error) {
          if (error instanceof GhError) {
            if (error.problem.kind === 'rate-limited') {
              const failures = (holds.get(host)?.failures ?? 0) + 1
              holds.set(host, { failures, until: error.retryAt ?? Date.now() + backoff(failures, intervals), limited: true })
            }
            if (error.problem.kind === 'missing' || error.problem.kind === 'signed-out') await checkGh()
            throw new RpcError('unavailable', problemText(error.problem))
          }
          throw error
        }
      }

      // Activity reads share the PR host budget. Only gh itself resolves a folder's default repository;
      // all API requests, including those following that lookup, must name a known host.
      const activityGh: Gh = async (args, opts) => {
        if (args[0] === 'repo' && args[1] === 'view' && opts?.cwd) return gh(args, opts)
        const index = args.indexOf('--hostname')
        const host = index >= 0 && args[index + 1]?.toLowerCase()
        if (!host) throw new RpcError('invalid', 'Missing GitHub host')
        await mayAsk({ host }, false)
        const run = await gh(args, opts)
        const { headers, status } = splitResponse(run.stdout)
        const reset = Number(headers['x-ratelimit-reset']) * 1000
        const error = run.code !== 0 || (status && status >= 400) ? problemOf(run, headers) : undefined
        const limited = error?.problem.kind === 'rate-limited' || (Number(headers['x-ratelimit-remaining']) < RESERVE && reset > Date.now())
        if (limited || (error && (run.code === null || /HTTP 5\d\d|timeout|timed out|connection/i.test(error.message)))) {
          const failures = (holds.get(host)?.failures ?? 0) + 1
          const retry = error?.retryAt ?? (limited ? reset : 0)
          const until = Math.max(holds.get(host)?.until ?? 0, retry > Date.now() ? retry : Date.now() + backoff(failures, intervals))
          holds.set(host, { failures, until, limited })
          console.error(`github: waiting until ${timeOf(until)} to ask ${host}: ${error?.message ?? 'low rate limit'}`)
        } else if (error?.problem.kind === 'signed-out') await checkGh()
        else if (!error && (holds.get(host)?.until ?? 0) <= Date.now()) holds.delete(host)
        return run
      }
      const reads = options.activity ?? activity
      const inspect = (url: string, brief = false) => once(`activity ${brief} ${url}`, () => reads.inspect(activityGh, url, signal, brief))
      superego.method(BROWSE, ({ cwd, kind }) => reads.browse(activityGh, cwd.replace(/^~(?=$|\/)/, homedir()), kind, signal), {
        params: obj({ cwd: str(), kind: union([lit('issue'), lit('pr'), lit('run'), lit('deployment')]) }),
      })
      superego.method(PREVIEW, ({ url }) => once(`preview ${url}`, () => activity.preview(activityGh, url, signal)), { params: obj({ url: str() }) })
      superego.method(INSPECT, ({ url }) => inspect(url), { params: obj({ url: str() }) })
      superego.method(LOG, ({ url, job, attempt }) => reads.log(activityGh, url, job, attempt, signal), {
        params: obj({ url: str(), job: int({ minimum: 1 }), attempt: int({ minimum: 1 }) }),
      })
      superego.action(defineAction({
        id: FOLLOW, title: 'Follow GitHub activity', expose: ['ui', 'cli'],
        description: 'Attach or detach an issue, run or deployment, or watch delivery for 24 hours after an attached pull request merges.',
        params: obj({ thread: str(), url: str(), remove: opt(bool()), events: opt(arr(str())), wake: opt(bool()) }),
        async run({ thread, url, remove, events = [], wake = false }) {
          await indexed
          await superego.threads.get(thread)
          // A stop needs no network, even while rate limited. For a PR, only the delivery watch lives here.
          if (remove || !events.length) {
            let found = false
            await state.update(thread, s => {
              if (!s?.activity?.some(f => matches(f.url, url))) return s
              found = true
              return { ...s, activity: s.activity.flatMap(f => !matches(f.url, url) ? f : remove || f.item.kind === 'pr' ? [] : { ...f, events: [], wake: false, cursor: { ...f.cursor, pending: undefined, noticeError: undefined } }) }
            })
            if (remove || found) return null
          }
          const detail = await inspect(url, true)
          const item = detail.item
          if (events.some(e => !Object.hasOwn(choices[item.kind], e))) throw new RpcError('invalid', `Unknown ${item.kind} event`)
          let next!: Tracked
          await state.update(thread, s => {
            const kept = s ?? empty()
            const watches = kept.activity ?? []
            const current = watches.find(f => matches(f.url, url) || matches(f.url, item.url))
            const link = kept.prs.find(p => matches(p.key, parsePr(item.url)?.key ?? ''))
            if (item.kind === 'pr') {
              if (!link) throw new RpcError('invalid', 'Attach this pull request first')
              if (!events.length || item.state === 'closed') throw new RpcError('invalid', 'Choose delivery events for an open or merged pull request')
            }
            next = advance(detail, events, wake, current).follow
            if (link) next.url = link.url
            if (expiredAt(next, Date.now())) throw new RpcError('invalid', 'This pull request merged at least 24 hours ago')
            if (next.error) console.error(`github: following ${url}: ${next.error}`)
            return { ...kept, activity: [...watches.filter(f => f !== current), next] }
          })
          following.add(thread)
          return publicFollow(next)
        },
      }))

      // One serial sweep, independent of PR requests (including the bounded wait while archiving).
      async function sweep() {
        const snapshots = new Map<string, Promise<Detail>>()
        for (const thread of following) {
          if (signal.aborted) return
          if (archived.has(thread)) continue
          const kept = await keptOf(thread)
          if (!kept?.activity?.length) { following.delete(thread); continue }
          for (const old of kept.activity) {
            if (signal.aborted || archived.has(thread)) break
            const now = Date.now()
            const expired = expiredAt(old, now)
            const merged = old.item.kind === 'pr' && Object.values(kept.summaries).some(p => matches(p.url, old.url) && p.state === 'merged')
            const pending = old.cursor.pending?.length
            const fast = pending || old.events.length && (old.item.tone === 'pending' || (old.cursor.until && old.cursor.until - now > deliveryWindow - intervals.hot))
            if (!expired && !(pending && !old.cursor.noticeError) && !(merged && !old.cursor.until && !old.error) && now - old.checkedAt < (fast ? intervals.fast : intervals.slow)) continue
            let next: Tracked | undefined
            let news: News[] = []
            if (!expired && old.cursor.pending?.length) {
              next = old
              news = old.cursor.pending
            } else if (!expired) {
              try {
                const snapshot = snapshots.get(old.url) ?? inspect(old.url, true)
                snapshots.set(old.url, snapshot)
                const result = advance(await snapshot, old.events, old.wake, old)
                next = { ...result.follow, url: old.url }
                news = result.news
              } catch (error) {
                next = { ...old, checkedAt: now, error: messageOf(error) }
              }
              if (next.error && next.error !== old.error) console.error(`github: following ${old.url}: ${next.error}`)
              if (expiredAt(next, Date.now()) || (next.item.kind === 'pr' && next.item.state === 'closed')) next = undefined
            }
            if (signal.aborted || archived.has(thread)) break
            // Commit only if still attached with this exact cursor and watch. A detach or edit wins over a late response.
            let committed = false
            await state.update(thread, s => {
              if (!s?.activity || archived.has(thread)) return s
              const current = s.activity.find(f => f.url === old.url)
              if (!same(current, old)) return s
              committed = true
              return { ...s, activity: s.activity.flatMap(f => f === current ? next ?? [] : f) }
            })
            if (!committed || archived.has(thread) || !next || !news.length || expiredAt(next, Date.now())) continue
            const headline = news.map(n => n.headline).join(' · ')
            const job = news.find(n => n.job)?.job
            const params = { url: next.url, ...(job ? { job } : {}) }
            const data = { ...params, headline, detail: next.item.title }
            let failure: string | undefined
            try {
              const { held } = await superego.threads.notice(thread, {
                kind: ACTIVITY_NOTICE, data, text: `${headline}: ${data.detail}`, failed: news.some(n => n.failed),
                agent: `${headline}. GitHub: ${next.url}`, ...(next.wake ? { wake: { source: next.url, most: WAKES } } : {}),
                actions: [{ label: 'Show', action: 'pane.open', params: { thread, kind: next.item.kind === 'pr' ? PANE : ACTIVITY, params } }],
              })
              if (held) console.error(`github: not waking thread ${thread} about ${next.url}: ${held}`)
            } catch (error) {
              failure = messageOf(error)
              console.error(`github: notifying ${thread} about ${next.url}: ${failure}`)
            }
            const sent = new Set(news.map(n => n.id))
            // Acknowledge only after acceptance. A rejected notice survives a restart and
            // retries without relying on GitHub still showing the same transition.
            await state.update(thread, s => {
              if (!s?.activity) return s
              return { ...s, activity: s.activity.map(f => {
                // An edit during delivery may have kept some events and added others.
                if (!f.cursor.pending?.some(n => sent.has(n.id))) return f
                if (failure !== undefined) return { ...f, checkedAt: Date.now(), cursor: { ...f.cursor, noticeError: failure } }
                const { pending, noticeError, ...cursor } = f.cursor
                const remaining = pending.filter(n => !sent.has(n.id))
                return { ...f, cursor: remaining.length ? { ...cursor, pending: remaining } : cursor }
              }) }
            })
          }
        }
      }

      /** Page `page` of `ref`'s files changed at `head` (the first page: as it is now, unless kept at `head`). */
      async function filesPage(ref: PrRef, page: number, head: string | undefined, asked: boolean): Promise<FilesPage> {
        let listing = listings.get(ref.key)
        if (page === 0 && !(listing && head && listing.head === head)) {
          listing = await once(`files ${ref.key} 0`, async () => {
            await mayAsk(ref, asked)
            const first = await counted(ref.host, fetchFilesPage(gh, ref, undefined, signal))
            const attributes = await counted(ref.host, fetchAttributes(gh, ref, first.head, signal))
            const generated = generatedBy(attributes.text)
            const fresh: Listing = { head: first.head, total: first.total, additions: first.additions, deletions: first.deletions, pages: [mark(first.files, generated)], cursors: [within(0, first.next)], generated }
            remember(listings, ref.key, fresh)
            while (listings.size > LISTINGS) listings.delete(listings.keys().next().value!)
            return fresh
          })
        }
        // The first page is the list as it is now, whatever head was known; a later one, of the list at `head` only.
        if (!listing || (page > 0 && head && listing.head !== head)) return { head: listing?.head ?? '', total: listing?.total ?? 0, additions: 0, deletions: 0, page, files: [], more: false, moved: true }
        remember(listings, ref.key, listing)
        // A page after the first: those before it first, each after the one before it.
        for (let at = listing.pages.length; at <= page; at++) {
          const cursor = listing.cursors[at - 1]
          if (!cursor) break
          const kept = listing
          const got = await once(`files ${ref.key}@${kept.head} ${at}`, async () => {
            if (kept.pages[at]) return true
            await mayAsk(ref, asked)
            const next = await counted(ref.host, fetchFilesPage(gh, ref, cursor, signal))
            if (next.head !== kept.head) { listings.delete(ref.key); return false }
            kept.pages[at] = mark(next.files, kept.generated)
            kept.cursors[at] = within(at, next.next)
            kept.total = next.total
            return true
          })
          if (!got) return { head: listing.head, total: listing.total, additions: listing.additions, deletions: listing.deletions, page, files: [], more: false, moved: true }
        }
        return { head: listing.head, total: listing.total, additions: listing.additions, deletions: listing.deletions, page, files: listing.pages[page] ?? [], more: Boolean(listing.cursors[page]) }
      }
      /**
       * The cursor after page `at`, unless the next page would be past the files GitHub gives diffs of (its files API,
       * the patches, stops at `FILES_CAP`): the rest are on GitHub only.
       */
      const within = (at: number, next: string | undefined) => (at + 1) * FILES_PAGE < FILES_CAP ? next : undefined
      const mark = (files: Omit<ChangedFile, 'generated'>[], generated: (path: string) => boolean): ChangedFile[] => files.map((f) => generated(f.path) ? { ...f, generated: true } : f)

      /** The patches of `ref`'s files `chunk * PATCH_CHUNK` on, at `head`: `moved` when it's been pushed to since. */
      async function patchesOf(ref: PrRef, head: string, chunk: number, asked: boolean): Promise<PatchesAnswer> {
        const id = `${ref.key}@${head}#${chunk}`
        const kept = patchCache.get(id)
        if (kept) { remember(patchCache, id, kept); return { files: kept } }
        if (chunk * PATCH_CHUNK >= FILES_CAP) throw new RpcError('invalid', `GitHub gives the diffs of a pull request's first ${FILES_CAP} files only`)
        return once(`patches ${id}`, async () => {
          await mayAsk(ref, asked)
          const got = await counted(ref.host, fetchPatches(gh, ref, chunk, PATCH_CHUNK, signal))
          // Fetched at another commit (GitHub names it), or not the files listed there: pushed to since.
          const listing = listings.get(ref.key)
          const listed = (i: number) => listing?.head === head ? listing.pages[Math.floor(i / FILES_PAGE)]?.[i % FILES_PAGE]?.path : undefined
          const moved = got.heads.some((h) => h !== head) || got.files.some((f, j) => { const path = listed(chunk * PATCH_CHUNK + j); return path !== undefined && path !== f.path })
          if (moved) { if (listing?.head === head) listings.delete(ref.key); return { files: [], moved: true } }
          remember(patchCache, id, got.files)
          patchChars += got.files.reduce((n, f) => n + (f.patch?.length ?? 0), 0)
          while (patchChars > PATCH_CHARS && patchCache.size > 1) {
            const [oldest, files] = patchCache.entries().next().value!
            patchCache.delete(oldest)
            patchChars -= files.reduce((n, f) => n + (f.patch?.length ?? 0), 0)
          }
          return { files: got.files }
        })
      }

      superego.method(FILES, async ({ url, page, head, asked }): Promise<FilesPage> => {
        const ref = parsePr(url)
        if (!ref) throw new RpcError('invalid', `Not a pull request's URL: ${url}`)
        return filesPage(ref, page ?? 0, head, asked === true)
      }, { params: obj({ url: str(), page: opt(int({ minimum: 0 })), head: opt(str()), asked: opt(bool()) }) })
      superego.method(PATCHES, async ({ url, head, chunk, asked }): Promise<PatchesAnswer> => {
        const ref = parsePr(url)
        if (!ref) throw new RpcError('invalid', `Not a pull request's URL: ${url}`)
        return patchesOf(ref, head, chunk, asked === true)
      }, { params: obj({ url: str(), head: str(), chunk: int({ minimum: 0 }), asked: opt(bool()) }) })

      // A pull request's diff by intent: fetched whole (once at a time), grouped by the thread's model, kept by the diff.
      const intents = intentGrouper({ complete: (request) => superego.complete(request), completeModel: (request) => superego.completeModel(request), dir: superego.dir })
      superego.method(INTENTS, async ({ url, thread: id, group }): Promise<IntentsAnswer> => {
        const ref = parsePr(url)
        if (!ref) throw new RpcError('invalid', `Not a pull request's URL: ${url}`)
        const thread = id ? await superego.threads.get(id) : undefined
        const { diff } = await once(`diff ${ref.key}`, async () => {
          await mayAsk(ref, group === true)
          return counted(ref.host, fetchDiff(gh, ref, signal))
        })
        return intents.group({
          diff, ...(thread ? { thread } : {}),
          group: group === true, signal,
        })
      }, { params: obj({ url: str(), thread: opt(str()), group: opt(bool()) }) })

      // ── The agent ────────────────────────────────────────────────────────────────────────────────────────────────
      const threadOfCall = (conversationId: unknown) => {
        const id = superego.threads.of(conversationId as never)
        if (!id) throw new Error('This tool works in a Superego thread only')
        return id
      }
      /** The thread's pull request a tool names (URL, owner/repo#N, #N), or the one leading its list. */
      async function named(thread: string, pr: string | undefined): Promise<PrKey> {
        if (pr && parsePr(pr)) return parsePr(pr)!.key
        const kept = await state.get(thread)
        const facts = [...kept?.prs ?? []].sort((a, b) => b.at - a.at).map((p) => kept!.summaries[p.key] ?? summaryOf(p.key, undefined, undefined))
        if (!pr) {
          const first = lead(facts)
          if (!first) throw new Error('This thread has no pull request. Attach one with pr_attach, or name one by its URL.')
          return first.key
        }
        const m = /^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/.exec(pr.trim())
        const found = m && facts.find((f) => f.number === Number(m[2]) && (!m[1] || f.repo.toLowerCase() === m[1].toLowerCase()))
        if (!found) throw new Error(`This thread has no pull request ${pr}: name it by its URL.`)
        return found.key
      }
      superego.agent(defineExtension({
        name: 'github',
        tools: [
          defineTool({
            name: VIEW_TOOL,
            description: "Look at a GitHub pull request: its state, description, checks (a failed one's run and the command for its logs), reviews, conversation and unresolved review comments. Without `pr`, the thread's own.",
            parameters: obj({ pr: opt(str({ description: "a pull request's URL, owner/repo#123 or #123 (one of the thread's); default: the thread's" })) }),
            replay: 'safe',
            async execute({ pr }, api) {
              const thread = threadOfCall(api.conversationId)
              const key = await named(thread, pr)
              const e = entries.get(key)
              const { detail, conversation } = await view(key, !e?.checkedAt || Date.now() - e.checkedAt > intervals.fast, { conversation: true })
              return { output: [{ type: 'text', text: digest(detail, conversation) }], details: { key, url: detail.url, state: detail.state ?? null } }
            },
          }),
          defineTool({
            name: ATTACH_TOOL,
            description: "Attach a GitHub pull request to this thread by its URL, when the user says it's this thread's (one opened by `gh pr create` here is attached by itself). Its state then shows on the thread.",
            parameters: obj({ url: str({ description: "the pull request's URL" }) }),
            async execute({ url }, api) {
              const thread = threadOfCall(api.conversationId)
              const ref = parsePr(url)
              if (ref) {
                if (!ghNow) await checkGh()
                if (!known(ref.host)) throw new Error(`gh isn't signed in to ${ref.host}, so its pull requests can't be followed. The user can run \`gh auth login --hostname ${ref.host}\`.`)
              }
              const summary = await attach(thread, url, 'agent')
              return { output: [{ type: 'text', text: `Attached ${summary.repo}#${summary.number} to this thread.` }], details: { key: summary.key, url: summary.url } }
            },
          }),
          defineTool({
            name: WATCH_TOOL,
            description: "Be woken when this thread's pull request's checks finish or it's reviewed (a notice tells you what happened), "
              + "instead of waiting on it yourself. Both unless said; `until: 'checks'` wakes you once, when its checks finish. Watching ends once it's merged or closed. `stop: true` stops it.",
            parameters: obj({
              pr: opt(str({ description: "a pull request's URL, owner/repo#123 or #123 (one of the thread's); default: the thread's" })),
              checks: opt(bool({ description: 'woken when its checks finish (passed or failed); default true' })),
              reviews: opt(bool({ description: "woken when it's reviewed or gets review comments; default true" })),
              until: opt(lit('checks', { description: "'checks': once, when its checks next finish" })),
              stop: opt(bool({ description: 'stop watching it' })),
            }),
            async execute({ pr, checks, reviews, until, stop }, api) {
              const thread = threadOfCall(api.conversationId)
              const key = await named(thread, pr)
              if (stop) {
                await setWatch(thread, key, undefined)
                return { output: [{ type: 'text', text: `No longer watching ${key}.` }], details: { key, watch: null } }
              }
              const watch = watchOf(checks, reviews, until)
              if (watch.checks === false && watch.reviews === false) throw new Error('Watching for neither checks nor reviews: say one, or stop: true.')
              await setWatch(thread, key, watch)
              const state = entries.get(key)?.detail?.state
              const ended = state === 'merged' || state === 'closed' ? ` It's ${state} already: nothing more will happen.` : ''
              return {
                output: [{ type: 'text', text: `Watching ${key} for ${watchWord(watch)}: you'll be woken with what happened. Don't wait on it yourself.${ended}` }],
                details: { key, watch },
              }
            },
          }),
          defineTool({
            name: DETACH_TOOL,
            description: "Detach a pull request from this thread: it's no longer shown here, nor attached again by itself.",
            parameters: obj({ pr: str({ description: "the pull request's URL, owner/repo#123 or #123" }) }),
            async execute({ pr }, api) {
              const thread = threadOfCall(api.conversationId)
              const key = await named(thread, pr)
              await detach(thread, key)
              return { output: [{ type: 'text', text: `Detached ${key} from this thread.` }], details: { key } }
            },
          }),
        ],
        // Which pull requests, and how to look: never how they stand, which would change it, and the prompt's cache with it.
        sections: [section(PROMPT_SECTION, async ({ conversationId }) => {
          const id = superego.threads.of(conversationId)
          const kept = id ? await keptOf(id) : undefined
          return promptLine([...kept?.prs ?? []].sort((a, b) => b.at - a.at).flatMap((p) => refOf(p.key) ?? []))
        })],
      }))

      // ── Starting ─────────────────────────────────────────────────────────────────────────────────────────────────
      // gh looked at, then every thread in a worktree of its own looked at for its branch's pull request, one at a time.
      void (async () => {
        await checkGh()
        await indexed
        later()
        for (const thread of await superego.threads.list() as ThreadInfo[]) {
          if (signal.aborted) return
          await lookAtBranch(thread.id).catch((error: unknown) => trouble(`branch ${thread.id}`, `looking at thread ${thread.id}'s branch failed: ${messageOf(error)}`, error))
        }
      })().catch((error: unknown) => { if (!signal.aborted) trouble('start', `starting failed: ${messageOf(error)}`, error) })

      return async () => {
        clearTimeout(timer)
        for (const t of settling.values()) clearTimeout(t)
        await ticking
        await sweeping
      }
    },
  })
}

export default githubExtension()
