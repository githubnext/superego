// What the Browser extension keeps of each thread across daemon restarts, in the thread's document, and publishes from
// there (KEPT): the sites the user said "Don't allow" to there (not asked again in that thread), and how each pane's page
// was left (`PaneHold`): taken over by the user (handed back as they do so, or on their next message), handed back since,
// or the agent stopped. Whether they have one now is their app's to say: kept in memory, and published, as it does
// (TAKEN). Read fails closed: a thread's state that can't be read refuses, said so.
import type { ScopedValue, ThreadState } from '@superegotools/daemon'
import type { PaneHold, TakenPages } from './control.ts'
import { DriveError } from './driver.ts'

/** Per-thread browser state persisted in the thread's document across daemon restarts. */
export type BrowserState = {
  /** Sites the user said "Don't allow" to in this thread (not asked again here). */
  refused?: string[]
  /** How its panes' pages were left, by pane. */
  holds?: Record<string, PaneHold>
}

/** A record, or none for any other value kept. */
const recordOf = (value: BrowserState | undefined): BrowserState => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
/** Whether the user took the page over, and hasn't handed it back that's known of. */
const taken = (hold: PaneHold | undefined) => hold?.state === 'taken' || hold?.state === 'wanted'

/**
 * The threads' browser state, kept in `store` and in memory; `now`, the pages the user has, as the apps say; `notice`
 * tells a thread of a write that failed in the background (a take-over's).
 */
export function browserState(store: ThreadState<BrowserState>, now: Pick<ScopedValue<TakenPages>, 'get' | 'set' | 'delete'>, notice: (thread: string, text: string) => void) {
  /** Sites the user said no to, by thread: in memory, backed by `store`. */
  const refused = new Map<string, Set<string>>()
  /** Each thread's changes to its holds, one after another as they came: waited on before they're read, and at teardown. */
  const pending = new Map<string, Promise<void>>()

  /** Change `thread`'s holds, after those before it; saved only as they change. A write that fails is said in the thread. */
  function change(thread: string, edit: (holds: Record<string, PaneHold>) => Record<string, PaneHold>): Promise<void> {
    const work = (pending.get(thread) ?? Promise.resolve()).then(async () => {
      try {
        // Its holds are changed here alone, one at a time.
        const was = recordOf(await store.get(thread)).holds ?? {}
        const holds = edit(was)
        if (JSON.stringify(holds) === JSON.stringify(was)) return
        await store.update(thread, (current) => {
          const { refused: sites } = recordOf(current)
          const kept = Object.keys(holds).length > 0
          return sites?.length || kept ? { ...(sites?.length ? { refused: sites } : {}), ...(kept ? { holds } : {}) } : undefined
        })
      } catch (error) {
        console.error(`Saving who has the page for thread ${thread}:`, error)
        notice(thread, `Couldn't save who has the page: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    pending.set(thread, work)
    void work.then(() => { if (pending.get(thread) === work) pending.delete(thread) })
    return work
  }

  /** The user has `pane`'s page now, on `host`; or no app says so (none). */
  function say(thread: string, pane: string, host?: string) {
    const { [pane]: _was, ...others } = now.get(thread)
    const next = host === undefined ? others : { ...others, [pane]: host }
    if (Object.keys(next).length) now.set(thread, next)
    else now.delete(thread)
  }

  /** Read and validate a thread's persisted browser state; fails closed with a surfaced error on corruption or I/O failure. */
  async function read(thread: string): Promise<BrowserState> {
    let kept: unknown
    try {
      kept = await store.get(thread)
    } catch (error) {
      console.error(`Reading browser state for thread ${thread}:`, error)
      throw new DriveError(`Couldn't read this thread's browser permissions: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (kept === undefined) return {}
    if (typeof kept !== 'object' || kept === null || Array.isArray(kept)) {
      console.error(`Invalid browser state for thread ${thread}:`, kept)
      throw new DriveError("This thread's saved browser permissions couldn't be read.")
    }
    const { refused: sites, holds } = kept as Record<string, unknown>
    if (sites !== undefined && (!Array.isArray(sites) || sites.some((s) => typeof s !== 'string'))) {
      console.error(`Invalid refused sites in browser state for thread ${thread}:`, sites)
      throw new DriveError("This thread's saved browser permissions couldn't be read.")
    }
    if (holds !== undefined && (typeof holds !== 'object' || holds === null || Array.isArray(holds))) {
      console.error(`Invalid takeover state in browser state for thread ${thread}:`, holds)
      throw new DriveError("This thread's saved browser permissions couldn't be read.")
    }
    return {
      ...(sites ? { refused: sites as string[] } : {}),
      ...(holds ? { holds: holds as Record<string, PaneHold> } : {}),
    }
  }

  return {
    /** Whether the user chose "Don't allow" for `site` in `thread`. */
    async isRefused(thread: string, site: string): Promise<boolean> {
      if (refused.get(thread)?.has(site)) return true
      const kept = await read(thread)
      if (!kept.refused?.length) return false
      const merged = new Set([...refused.get(thread) ?? [], ...kept.refused])
      refused.set(thread, merged)
      return merged.has(site)
    },

    /** Record a per-thread "Don't allow" for `site`; fails closed with a surfaced error if persistence fails. */
    async rememberRefused(thread: string, site: string): Promise<void> {
      refused.set(thread, new Set([...refused.get(thread) ?? [], site]))
      try {
        await store.update(thread, (current) => {
          const base = recordOf(current)
          const list = Array.isArray(base.refused) ? base.refused.filter((s): s is string => typeof s === 'string') : []
          if (list.includes(site)) return current
          return { ...base, refused: [...list, site] }
        })
      } catch (error) {
        console.error(`Saving refused site ${site} for thread ${thread}:`, error)
        throw new DriveError(`The user didn't let the agent use ${site} in this thread, and saving that refusal failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    },

    /** The user has `pane`'s page, on `host`, as the app there says (again, as it's back). */
    markTaken(thread: string, pane: string, host: string) {
      say(thread, pane, host)
      return change(thread, (holds) => ({ ...holds, [pane]: { state: holds[pane]?.state === 'wanted' ? 'wanted' : 'taken', host } }))
    },
    /** The agent asked for `pane`'s page, and was refused, as the user has it. */
    markWanted: (thread: string, pane: string) => change(thread, (holds) => ({ ...holds, [pane]: { ...holds[pane], state: 'wanted' } })),
    /** The user handed `pane`'s page back. */
    markHandedBack(thread: string, pane: string) {
      say(thread, pane)
      return change(thread, (holds) => ({ ...holds, [pane]: { state: 'handedBack' } }))
    },
    /** The app with `pane`'s page went: whether the user has it isn't known, and isn't said. */
    markAway(thread: string, pane: string) { say(thread, pane) },
    /** An app on `host` said every page the user has there (`pages`): of `threads`', one it didn't say is theirs no more. */
    known: (threads: Iterable<string>, host: string, pages: { thread: string; pane: string }[]) => Promise.all([...threads].map((thread) => change(thread, (holds) =>
      Object.fromEntries(Object.entries(holds).filter(([pane, hold]) => !(taken(hold) && hold.host === host && now.get(thread)[pane] === undefined && !pages.some((p) => p.thread === thread && p.pane === pane))))))),
    /** The agent was stopped, having used `panes`: one the user has stays theirs, the agent no longer waiting for it. */
    markStopped: (thread: string, panes: Iterable<string>) => change(thread, (holds) => {
      const next = { ...holds }
      for (const pane of panes) next[pane] = taken(next[pane]) ? { ...next[pane], state: 'taken' } : { state: 'stopped' }
      return next
    }),
    /** Forget how `pane`'s page was left (the agent has it again, or it's gone), or every page left as one of `states`. */
    clear(thread: string, pane: string) {
      say(thread, pane)
      return change(thread, ({ [pane]: _gone, ...holds }) => holds)
    },
    clearLeft: (thread: string, ...states: PaneHold['state'][]) => change(thread, (holds) =>
      Object.fromEntries(Object.entries(holds).filter(([, { state }]) => !states.includes(state)))),

    /** The panes of `thread` the user has, or had when last heard of, writes under way done first. Throws if it can't be read. */
    async taken(thread: string): Promise<string[]> {
      await pending.get(thread)
      const kept = Object.entries((await read(thread)).holds ?? {}).flatMap(([pane, hold]) => taken(hold) ? [pane] : [])
      return [...new Set([...Object.keys(now.get(thread)), ...kept])]
    },

    /** `thread` archived: what's kept in memory goes; its document keeps its refusals. */
    forget(thread: string) {
      refused.delete(thread)
      now.delete(thread)
    },

    /** Every write under way, done. */
    async flush() {
      while (pending.size) await Promise.all(pending.values())
    },
  }
}

export type BrowserStates = ReturnType<typeof browserState>
