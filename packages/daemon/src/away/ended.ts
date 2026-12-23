// Where a thread went that isn't where it was (`thread.where`): a start to the thread it became, a thread to the copy kept
// of it once its machine is gone. Each step is written in the transaction that makes it so.
import { RpcError, type ThreadId, type ThreadPlace } from '@superegotools/protocol'
import { buildSiblingHandoff } from '../handoff.ts'
import type { CopyStore } from './copies.ts'
import type { Store } from './parts.ts'

const SCHEMA = `CREATE TABLE IF NOT EXISTS went (
  machine TEXT NOT NULL, thread TEXT NOT NULL, to_machine TEXT NOT NULL, to_thread TEXT NOT NULL, PRIMARY KEY (machine, thread)
) STRICT`

export type Went = ReturnType<typeof createWent>

export function createWent(store: Store) {
  store.run(SCHEMA)
  const next = ({ machine, thread }: ThreadPlace): ThreadPlace | undefined =>
    store.all<ThreadPlace>('SELECT to_machine AS machine, to_thread AS thread FROM went WHERE machine = ? AND thread = ?', machine, thread)[0]
  return {
    /** It's there from now: inside a `Store.transaction`. */
    to(from: ThreadPlace, to: ThreadPlace) {
      store.run('INSERT OR REPLACE INTO went (machine, thread, to_machine, to_thread) VALUES (?, ?, ?, ?)', from.machine, from.thread, to.machine, to.thread)
    },
    /** What it leads to is gone for good: nothing leads there any more, however many steps on. */
    forget(at: ThreadPlace) {
      for (const from of store.all<ThreadPlace>('SELECT machine, thread FROM went WHERE to_machine = ? AND to_thread = ?', at.machine, at.thread)) {
        store.run('DELETE FROM went WHERE machine = ? AND thread = ?', from.machine, from.thread)
        this.forget(from)
      }
    },
    /** `thread.where`: where it is now, to the end; null, nowhere else. */
    where(at: ThreadPlace): ThreadPlace | null {
      let found: ThreadPlace | undefined
      const seen = new Set<string>()
      for (let now = next(at); now && !seen.has(`${now.machine}/${now.thread}`); now = next(now)) {
        seen.add(`${now.machine}/${now.thread}`)
        found = now
      }
      return found ?? null
    },
  }
}

/** `thread.handoffDraft` of a thread kept here for good: from its copy, as a thread here is drafted from its transcript. */
export function draftOfKept(copies: Pick<CopyStore, 'info' | 'history'>, thread: ThreadId, at?: number) {
  const info = copies.info('', thread)
  if (!info) throw new RpcError('not_found', `No thread ${thread}`)
  type Entries = Parameters<typeof buildSiblingHandoff>[0]
  let entries: Entries = []
  let before = at === undefined ? Number.MAX_SAFE_INTEGER : at + 1
  for (;;) {
    const page = copies.history('', thread, before, 200)
    entries = [...page.entries as unknown as Entries, ...entries]
    if (!page.more || !page.entries.length) break
    before = page.entries[0]!.id
  }
  if (at !== undefined && Number(entries.at(-1)?.id) !== at) throw new RpcError('not_found', `No entry ${at} in thread ${thread}'s transcript`)
  const runtime = info.agent?.title ?? 'Superego'
  const built = buildSiblingHandoff(entries, { title: info.title, runtime, ...(at !== undefined ? { at } : {}) })
  return {
    title: info.title.endsWith(' (handoff)') ? info.title : `${info.title} (handoff)`,
    cwd: info.copy?.ended?.next?.cwd ?? '', prompt: built.prompt,
    source: { thread, title: info.title, runtime, ...(at !== undefined ? { at } : {}) }, omitted: built.omitted,
  }
}
