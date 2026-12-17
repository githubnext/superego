// Thread, continuation, folder, and process-record indexes for O(1) ownership lookups and publishing.
import type { ThreadInfo } from '@superegotools/protocol'
import type { ProcessRecord } from './runner.ts'
import type { Owner, ProcessFacts } from './shared.ts'

function addToSet(map: Map<string, Set<string>>, key: string, value: string) {
  let set = map.get(key)
  if (!set) map.set(key, set = new Set())
  set.add(value)
}

function removeFromSet(map: Map<string, Set<string>>, key: string, value: string) {
  const set = map.get(key)
  if (!set) return
  set.delete(value)
  if (set.size === 0) map.delete(key)
}

export class ProcessIndex {
  readonly threads = new Map<string, ThreadInfo>()
  private readonly continues = new Map<string, string>()
  /** Threads by their working folder (`cwd -> Set<threadId>`), for O(1) lookup when a folder process changes. */
  private readonly threadsByFolder = new Map<string, Set<string>>()
  /** Reverse continuation index (`parentId -> Set<childId>`), for finding descendant threads when a thread's process changes. */
  private readonly continuedBy = new Map<string, Set<string>>()
  /** Processes indexed by thread owner and folder owner so `listOf` avoids scanning all `runner.records`. */
  private readonly recordsByThread = new Map<string, Set<ProcessRecord>>()
  private readonly recordsByFolder = new Map<string, Set<ProcessRecord>>()

  know(thread: ThreadInfo) {
    const prev = this.threads.get(thread.id)
    if (prev && prev.cwd !== thread.cwd) removeFromSet(this.threadsByFolder, prev.cwd, thread.id)
    if (thread.archived) this.forgetThread(thread.id)
    else {
      this.threads.set(thread.id, thread)
      addToSet(this.threadsByFolder, thread.cwd, thread.id)
    }
    if (thread.continues) {
      this.continues.set(thread.id, thread.continues)
      addToSet(this.continuedBy, thread.continues, thread.id)
    }
  }

  forgetThread(id: string) {
    const prev = this.threads.get(id)
    if (prev) removeFromSet(this.threadsByFolder, prev.cwd, id)
    this.threads.delete(id)
  }

  replaceThreads(all: Iterable<ThreadInfo>) {
    this.threads.clear()
    this.threadsByFolder.clear()
    for (const thread of all) this.know(thread)
  }

  /** A thread and those it continues: their processes are its. */
  lineOf(id: string): string[] {
    const ids = [id]
    for (let at = this.continues.get(id); at && !ids.includes(at); at = this.continues.get(at)) ids.push(at)
    return ids
  }

  /** Active threads affected by a change to a process with `owner` (its thread + continuations, or its folder's threads). */
  affectedBy(owner: Owner): string[] {
    if ('folder' in owner) return [...(this.threadsByFolder.get(owner.folder) ?? [])]
    if ('thread' in owner) {
      const result: string[] = []
      const seen = new Set<string>()
      const queue = [owner.thread]
      for (let i = 0; i < queue.length; i++) {
        const id = queue[i]!
        if (seen.has(id)) continue
        seen.add(id)
        if (this.threads.has(id)) result.push(id)
        const children = this.continuedBy.get(id)
        if (children) for (const child of children) queue.push(child)
      }
      return result
    }
    return []
  }

  indexRecord(record: ProcessRecord) {
    if ('thread' in record.owner) {
      let set = this.recordsByThread.get(record.owner.thread)
      if (!set) this.recordsByThread.set(record.owner.thread, set = new Set())
      set.add(record)
    } else if ('folder' in record.owner) {
      let set = this.recordsByFolder.get(record.owner.folder)
      if (!set) this.recordsByFolder.set(record.owner.folder, set = new Set())
      set.add(record)
    }
  }

  unindexRecord(record: ProcessRecord) {
    if ('thread' in record.owner) {
      const set = this.recordsByThread.get(record.owner.thread)
      if (set) { set.delete(record); if (set.size === 0) this.recordsByThread.delete(record.owner.thread) }
    } else if ('folder' in record.owner) {
      const set = this.recordsByFolder.get(record.owner.folder)
      if (set) { set.delete(record); if (set.size === 0) this.recordsByFolder.delete(record.owner.folder) }
    }
  }

  rebuildRecords(records: Iterable<ProcessRecord>) {
    this.recordsByThread.clear()
    this.recordsByFolder.clear()
    for (const record of records) this.indexRecord(record)
  }

  /** A thread's processes and its folder's: its own first, then by when each was made. */
  listOf(id: string): ProcessRecord[] {
    const result: ProcessRecord[] = []
    for (const ancestor of this.lineOf(id)) {
      const set = this.recordsByThread.get(ancestor)
      if (set) for (const p of set) result.push(p)
    }
    const cwd = this.threads.get(id)?.cwd
    if (cwd) {
      const set = this.recordsByFolder.get(cwd)
      if (set) for (const p of set) result.push(p)
    }
    return result.sort((a, b) => Number('folder' in a.owner) - Number('folder' in b.owner) || a.createdAt - b.createdAt)
  }

  factsOf(id: string): ProcessFacts | undefined {
    const list = this.listOf(id)
    const facts = {
      running: list.filter((p) => p.state === 'running' || p.state === 'stopping').length,
      starting: list.filter((p) => p.state === 'starting').length,
      failed: list.filter((p) => p.state === 'failed' && !p.seen).length,
    }
    return facts.running || facts.starting || facts.failed ? facts : undefined
  }
}
