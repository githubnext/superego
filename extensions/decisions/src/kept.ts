// Where decisions are kept: on the machine whose threads recorded or asked them, and nowhere else. One JSON file per
// scope in the extension's folder: a project's id, or a conversation's outside any project. One write at a time, over
// all of them, each checked against the records as they stand in the write itself (records.ts); so a list that moves
// (a project that's another now, a folder now a project's) takes all that was written before, and what comes to the old
// place after goes to the new.
import { mkdir, readdir, rename } from 'node:fs/promises'
import { join as pathTo } from 'node:path'
import type { DaemonApi } from '@superegotools/daemon'
import type { Decision, Json, ThreadInfo } from '@superegotools/protocol'
import { isPrepared, join, NONE, problemOf, Refused, upgrade, type Truth } from './records.ts'
import { conversationScope, FRESH, isConversation, isLikeNumber, isNew, RECORDS, type Fresh } from './shared.ts'

/**
 * A scope's file. `told`: what's been passed on already. `was`: the projects it was before, and whose records it took along. `aside`: records
 * this version can't read, as they were. `asked`: what was asked of the user when that was a record too (version 1), as
 * it was: those answered with a standing choice are decisions still, under the same ids.
 */
type Kept = { version: 2; truth: Truth; told: string[]; was?: string[]; aside?: Json[]; asked?: Json[] }
const EMPTY: Kept = { version: 2, truth: NONE, told: [] }

/** A first version's file as this one keeps it: what was asked kept apart, the decisions without what only a question had. Once. */
function upgraded(kept: Omit<Kept, 'version'> & { version: number }): Kept {
  if (kept.version === 2) return kept as Kept
  const now = kept.truth.decisions.map((d) => ({ was: d as unknown as Json, ...upgrade(d) }))
  const asked = now.filter((d) => d.asked).map((d) => d.was)
  return {
    ...kept, version: 2, truth: { ...kept.truth, decisions: now.flatMap((d) => d.decision === undefined ? [] : [d.decision as Decision]) },
    ...(asked.length ? { asked: [...kept.asked ?? [], ...asked] } : {}),
  }
}

export type Store = ReturnType<typeof createStore>
type Listener = (scope: string, now: readonly Decision[], before: readonly Decision[]) => void

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const has = (kept: Kept | undefined) => Boolean(kept && (kept.truth.last || kept.truth.decisions.length || kept.aside?.length || kept.asked?.length))

/**
 * `given` as they go into a list with `there`: one whose id another thread's record has already, or that reads as a number
 * (Lead's were six letters long, `d12345` among them), gets a longer one, the old kept as a name for it, and what's been
 * told of it goes by that.
 */
function distinct(given: readonly Decision[], told: readonly string[], there: readonly Decision[]): { decisions: Decision[]; told: string[] } {
  const taken = new Map(there.map((d) => [d.id, d.thread?.id]))
  const now = new Map<string, string>()
  for (const d of given) if (isLikeNumber(d.id) || (taken.has(d.id) && taken.get(d.id) !== d.thread?.id)) now.set(d.id, `${d.id}-${d.thread?.id ?? 'other'}`)
  if (!now.size) return { decisions: [...given], told: [...told] }
  const at = (id: string) => now.get(id) ?? id
  return {
    decisions: given.map((d) => ({ ...d, id: at(d.id), ...(now.has(d.id) ? { names: [...new Set([...d.names ?? [], d.id])] } : {}), ...(d.to === undefined ? {} : { to: at(d.to) }), ...(d.replaces ? { replaces: d.replaces.map(at) } : {}) })),
    told: told.map((what) => what.split(':').map(at).join(':')),
  }
}

export function createStore(superego: DaemonApi) {
  const records = superego.scopedValue<Decision[]>(RECORDS, [])
  const fresh = superego.value<Fresh>(FRESH, {})
  const held = new Map<string, Kept>()
  const listeners = new Set<Listener>()
  const failed = (what: string) => (error: unknown) => { if (!superego.signal.aborted) superego.problem(`${what} failed: ${message(error)}`) }

  const isListed = (scope: string) => superego.projects.list().some((p) => p.id === scope)
  const nameOf = (scope: string) => isConversation(scope) ? `thread ${scope.slice(2)}` : superego.projects.list().find((p) => p.id === scope)?.name ?? scope
  const files = new Map<string, ReturnType<typeof superego.jsonFile<Json>>>()
  const fileOf = (scope: string) => {
    let file = files.get(scope)
    if (!file) {
      file = superego.jsonFile<Json>(`${scope}.json`, {
        empty: EMPTY as unknown as Json,
        check: (data) => { const k = data as { version?: unknown; truth?: { decisions?: unknown }; told?: unknown } | null; return (k?.version === 1 || k?.version === 2) && Array.isArray(k.truth?.decisions) && Array.isArray(k.told) ? undefined : 'it isn’t a project’s decisions' },
        trouble: (problem) => { if (problem) superego.problem(`Decisions of ${nameOf(scope)}: ${problem}`) },
      })
      files.set(scope, file)
    }
    return file
  }

  /** Those of `all` this version can read; each other said, and kept as it is. */
  function readable(scope: string, all: readonly unknown[]): { good: Decision[]; bad: Json[] } {
    const good: Decision[] = [], bad: Json[] = []
    const ids = new Set<string>()
    for (const d of all) {
      const problem = problemOf(d) ?? (ids.has((d as Decision).id) ? 'there are two of it' : undefined)
      if (problem === undefined) { good.push(d as Decision); ids.add((d as Decision).id) } else {
        bad.push(d as Json)
        superego.problem(`One of the decisions of ${nameOf(scope)} can’t be read here (${problem}): it’s set aside`)
      }
    }
    return { good, bad }
  }
  const loading = new Map<string, Promise<Kept>>()
  function load(scope: string): Promise<Kept> {
    const now = held.get(scope)
    if (now) return Promise.resolve(now)
    let read = loading.get(scope)
    if (!read) {
      read = fileOf(scope).read().then((data) => {
        // Saved so with the next write; until then, read so each time.
        const kept = upgraded(data as unknown as Kept)
        const { good, bad } = readable(scope, kept.truth.decisions)
        const count = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0 ? n as number : 0
        const next: Kept = {
          ...kept, told: kept.told.filter((t) => typeof t === 'string'), ...(bad.length ? { aside: [...Array.isArray(kept.aside) ? kept.aside : [], ...bad] } : {}),
          truth: {
            // Never a number again that a record here, read or not, has had.
            rev: count(kept.truth.rev), last: Math.max(count(kept.truth.last), ...[...good, ...bad].map((d) => count((d as { number?: unknown } | null)?.number))), decisions: good,
            prepared: Object.fromEntries(Object.entries(kept.truth.prepared ?? {}).filter(([, p]) => isPrepared(p))),
          },
        }
        held.set(scope, next)
        return next
      }).finally(() => loading.delete(scope))
      loading.set(scope, read)
    }
    return read
  }

  // ── Writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  let writing: Promise<unknown> = Promise.resolve()
  /** `work` once everything asked for before it is done, and before anything after. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = writing.then(work)
    writing = run.catch(() => undefined)
    return run
  }
  /** Where a scope's records went, for what still comes for it. */
  const moved = new Map<string, string>()
  const placeOf = (scope: string) => { let at = scope; for (const passed = new Set<string>(); moved.has(at) && !passed.has(at);) { passed.add(at); at = moved.get(at)! } return at }

  /** Change a scope's file, in a turn: checked, saved, then said to whoever watches. */
  async function write(scope: string, edit: (kept: Kept) => Kept) {
    const before = await load(scope)
    let next = edit(before)
    if (next === before) return
    // What the project was before it was another's, from its first list on: to go back with it, however the list began.
    const was = superego.projects.list().find((p) => p.id === scope)?.was
    if (was && !next.was?.includes(was)) next = { ...next, was: [...next.was ?? [], was] }
    if (next.truth !== before.truth) for (const d of next.truth.decisions) if (d.rev > before.truth.rev) { const problem = problemOf(d); if (problem) throw new Refused(`That can’t be kept: ${problem}`) }
    await fileOf(scope).save(next as unknown as Json)
    held.set(scope, next)
    if (next.truth.decisions === before.truth.decisions || superego.signal.aborted) return
    publish(scope)
    for (const listener of listeners) listener(scope, next.truth.decisions, before.truth.decisions)
  }
  const change = (scope: string, edit: (kept: Kept) => Kept) => inTurn(() => write(placeOf(scope), edit))

  function publish(scope: string) {
    const { decisions } = held.get(scope)!.truth
    records.set(scope, decisions)
    if (isConversation(scope)) return
    const news = decisions.filter(isNew)
    const count = { direction: news.filter((d) => d.weight === 'direction').length, notable: news.filter((d) => d.weight === 'notable').length }
    const { [scope]: before, ...rest } = fresh.get()
    if ((before?.direction ?? 0) !== count.direction || (before?.notable ?? 0) !== count.notable) fresh.set(news.length ? { ...rest, [scope]: count } : rest)
  }

  // ── Moves ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * In a turn: what `from` holds goes to `to`, with what's been told of it, in one write; then its file is put aside.
   * Stopped between, it's done again: what's there already stays as it is there. `back`: a project that's itself again.
   */
  async function move(from: string, to: string, back = false) {
    const kept = await load(from)
    if (has(kept)) {
      await write(to, (at) => {
        const was = [...new Set([...at.was ?? [], ...kept.was ?? [], ...(back || isConversation(from) ? [] : [from])])].filter((scope) => scope !== to)
        const aside = [...at.aside ?? [], ...(kept.aside ?? []).filter((a) => !at.aside?.some((b) => JSON.stringify(a) === JSON.stringify(b)))]
        const asked = [...at.asked ?? [], ...(kept.asked ?? []).filter((a) => !at.asked?.some((b) => JSON.stringify(a) === JSON.stringify(b)))]
        const news = distinct(kept.truth.decisions, kept.told, at.truth.decisions)
        return { ...at, truth: join(at.truth, { ...kept.truth, decisions: news.decisions }), told: [...new Set([...at.told, ...news.told])], ...(was.length ? { was } : {}), ...(aside.length ? { aside } : {}), ...(asked.length ? { asked } : {}) }
      })
      await rename(pathTo(superego.dir, `${from}.json`), pathTo(superego.dir, `${from}.json.moved`))
    }
    moved.delete(to)
    moved.set(from, to)
    files.delete(from)
    held.delete(from)
    records.delete(from)
    const { [from]: _, ...rest } = fresh.get()
    fresh.set(rest)
  }
  /** Projects as their service has them by now: one that's another's (`was`) takes its records along, and back as it's itself again. */
  const settle = () => inTurn(async () => {
    const projects = superego.projects.list()
    const isHere = (id: string) => projects.some((p) => p.id === id)
    for (const { id, was } of projects) if (was && has(held.get(was)) && !isHere(was)) await move(was, id)
    for (const { id } of projects) {
      if (has(held.get(id))) continue
      const from = [...held].find(([scope, kept]) => scope !== id && kept.was?.includes(id))?.[0]
      if (from && !isHere(from)) await move(from, id, true)
      // What it was in is still a project here (another folder's): its own are as they were when it left.
      else if (from) {
        // None were kept before it joined: there's nothing of its own to go back to.
        await rename(pathTo(superego.dir, `${id}.json.moved`), pathTo(superego.dir, `${id}.json`)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
        for (const map of [files, held, moved]) map.delete(id)
        await load(id)
        publish(id)
        await write(from, (kept) => ({ ...kept, was: kept.was!.filter((scope) => scope !== id) }))
      }
    }
  })

  /** Where a thread's decisions are kept: its project's, or outside one, its conversation's (the thread at the top). */
  async function scopeOf(thread: ThreadInfo): Promise<string> {
    let top = thread
    for (let i = 0; top.parent && i < 50; i++) {
      const parent = await superego.threads.get(top.parent).catch(() => undefined)
      if (!parent) break
      top = parent
    }
    const conversation = conversationScope(top.id)
    const id = thread.project.id
    // In no project (any more): a list of its own, whatever became of one before.
    if (!id || !isListed(id)) { moved.delete(conversation); return conversation }
    if (held.has(conversation)) await inTurn(async () => { if (held.has(conversation)) await move(conversation, id) })
    return id
  }

  /** Every file read, each by itself. */
  async function start() {
    await mkdir(superego.dir, { recursive: true, mode: 0o700 })
    for (const name of await readdir(superego.dir)) {
      const scope = /^([\w.-]+)\.json$/.exec(name)?.[1]
      if (!scope) continue
      try { await load(scope); publish(scope) } catch (error) { failed(`Reading the decisions of ${nameOf(scope)}`)(error) }
    }
    await settle().catch(failed('Following the projects'))
    superego.projects.onChange(() => { void settle().catch(failed('Following the projects')) })
  }

  return {
    opened: start(), scopeOf, nameOf,
    edit: (scope: string, act: (truth: Truth) => Truth) => change(scope, (kept) => { const truth = act(kept.truth); return truth === kept.truth ? kept : { ...kept, truth } }),
    all: async (scope: string): Promise<readonly Decision[]> => (await load(placeOf(scope))).truth.decisions,
    prepared: async (scope: string) => Object.entries((await load(placeOf(scope))).truth.prepared),
    scopes: () => [...held.keys()],
    /** What was asked of the user when that was a record too, as it was (`Kept.asked`). */
    asked: async (scope: string): Promise<readonly Json[]> => (await load(placeOf(scope))).asked ?? [],
    told: (scope: string) => { const all = new Set(held.get(placeOf(scope))?.told); return (what: string) => all.has(what) },
    tell: (scope: string, what: string[]) => change(scope, (kept) => what.every((w) => kept.told.includes(w)) ? kept : { ...kept, told: [...new Set([...kept.told, ...what])] }),
    /** Hear a scope's records change. */
    onChange(listener: Listener) { listeners.add(listener) },
  }
}
