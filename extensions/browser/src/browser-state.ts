// What the Browser extension keeps of each thread across daemon restarts, in the thread's document: the sites the user
// said "Don't allow" to there (not asked again in that thread), and whether they took over its page (handed back on
// their next message). Read fails closed: a thread's state that can't be read refuses, said so.
import type { ThreadState } from '@superegotools/daemon'
import { DriveError } from './driver.ts'

/** Per-thread browser state persisted in the thread's document across daemon restarts. */
export type BrowserState = {
  /** Sites the user said "Don't allow" to in this thread (not asked again here). */
  refused?: string[]
  /** Whether the user took over a page in this thread (handed back on their next message). */
  taken?: boolean
}

/** A record, or none for any other value kept. */
const recordOf = (value: BrowserState | undefined): BrowserState => value && typeof value === 'object' && !Array.isArray(value) ? value : {}

/**
 * The threads' browser state, kept in `store` and in memory; `notice` tells a thread of a write that failed in the
 * background (a take-over's).
 */
export function browserState(store: ThreadState<BrowserState>, notice: (thread: string, text: string) => void) {
  /** Sites the user said no to, by thread: in memory, backed by `store`. */
  const refused = new Map<string, Set<string>>()
  /** The threads whose page the user took over: a message from them hands it back. */
  const taken = new Set<string>()
  /** Writes under way, by thread: waited on before a thread's state is read for a hand-back, and all at teardown. */
  const pending = new Map<string, Set<Promise<void>>>()

  const track = (thread: string, work: Promise<void>) => {
    let set = pending.get(thread)
    if (!set) pending.set(thread, (set = new Set()))
    set.add(work)
    void work.finally(() => {
      set.delete(work)
      if (!set.size && pending.get(thread) === set) pending.delete(thread)
    })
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
    const { refused: sites, taken: wasTaken } = kept as Record<string, unknown>
    if (sites !== undefined && (!Array.isArray(sites) || sites.some((s) => typeof s !== 'string'))) {
      console.error(`Invalid refused sites in browser state for thread ${thread}:`, sites)
      throw new DriveError("This thread's saved browser permissions couldn't be read.")
    }
    if (wasTaken !== undefined && typeof wasTaken !== 'boolean') {
      console.error(`Invalid takeover state in browser state for thread ${thread}:`, wasTaken)
      throw new DriveError("This thread's saved browser permissions couldn't be read.")
    }
    return {
      ...(sites ? { refused: sites as string[] } : {}),
      ...(wasTaken ? { taken: true } : {}),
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

    /** The user took over `thread`'s page: saved in the background, the thread told if that fails. */
    markTaken(thread: string) {
      taken.add(thread)
      track(thread, store.update(thread, (current) => {
        const base = recordOf(current)
        return base.taken ? current : { ...base, taken: true }
      }).catch((error: unknown) => {
        console.error(`Saving takeover state for thread ${thread}:`, error)
        notice(thread, `Couldn't save that you took over the page: ${error instanceof Error ? error.message : String(error)}`)
      }))
    },

    /** Whether the user took over `thread`'s page, its writes under way done first. Throws if it can't be read. */
    async wasTaken(thread: string): Promise<boolean> {
      while (pending.get(thread)?.size) await Promise.allSettled([...pending.get(thread)!])
      return taken.has(thread) || (await read(thread)).taken === true
    },

    /** `thread`'s page is the agent's again. */
    async clearTaken(thread: string) {
      taken.delete(thread)
      await store.update(thread, (current) => {
        if (!current || typeof current !== 'object' || Array.isArray(current) || !current.taken) return current
        const { taken: _was, ...rest } = current
        return rest.refused?.length ? rest : undefined
      })
    },

    /** `thread` archived: what's kept in memory goes; its document keeps its refusals. */
    forget(thread: string) { refused.delete(thread) },

    /** Every write under way, done. */
    async flush() {
      while (pending.size) await Promise.allSettled([...pending.values()].flatMap((set) => [...set]))
    },
  }
}

export type BrowserStates = ReturnType<typeof browserState>
