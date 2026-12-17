// Shared `threads.watch` broadcaster: one `list()` + one `JSON.stringify()` per filter (`hidden`, `snoozed`),
// fanned out to every subscribed watcher with the pre-serialized JSON array so each client connection wraps it
// without re-stringifying `ThreadInfo[]`.
import type { ThreadInfo } from '@superegotools/protocol'

type ListWatch = {
  listeners: Set<(value: ThreadInfo[], json: string) => void>
  lastJson: string
  listing: boolean
  again: boolean
  off?: () => void
}

export function createThreadListWatch({
  list,
  onChanged,
}: {
  list(options: { hidden?: boolean; snoozed?: boolean }): Promise<ThreadInfo[]>
  onChanged(listener: () => void): () => void
}) {
  const listWatches = new Map<string, ListWatch>()

  /** The thread list's watchers, `hidden` (those in no list) or not, of the snoozed threads or the rest (`snoozed`). */
  return async function watchList(
    { hidden = false, snoozed = false }: { hidden?: boolean; snoozed?: boolean },
    listener: (value: ThreadInfo[], json: string) => void,
  ): Promise<{ value: ThreadInfo[]; stop: () => void }> {
    const key = `${hidden}|${snoozed}`
    const bucket = listWatches.get(key) ?? { listeners: new Set(), lastJson: '', listing: false, again: false }
    listWatches.set(key, bucket)
    const push = async () => {
      if (bucket.listing) { bucket.again = true; return }
      bucket.listing = true
      try {
        do {
          bucket.again = false
          if (!bucket.listeners.size) break
          const value = await list({ hidden, snoozed })
          const json = JSON.stringify(value)
          if (json !== bucket.lastJson) {
            bucket.lastJson = json
            for (const notify of [...bucket.listeners]) {
              if (bucket.listeners.has(notify)) notify(value, json)
            }
          }
        } while (bucket.again && bucket.listeners.size)
      } catch (error) {
        console.error('Listing threads for a watch', error)
      } finally { bucket.listing = false }
    }
    if (!bucket.off) bucket.off = onChanged(push)
    const value = await list({ hidden, snoozed })
    bucket.lastJson = JSON.stringify(value)
    bucket.listeners.add(listener)
    const stop = () => {
      bucket.listeners.delete(listener)
      if (!bucket.listeners.size && bucket.off) {
        bucket.off()
        bucket.off = undefined
        bucket.lastJson = ''
      }
    }
    return { value, stop }
  }
}
