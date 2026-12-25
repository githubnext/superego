// Copies of an owned machine's threads, kept here: what's shown of them while it sleeps, and for good once it's gone. Of
// each thread its ThreadInfo, its transcript's entries (text whole; images as thumbnails, IMAGES_LIMIT of them, newest
// first), and its agent and usage documents. Not its files.
//
// A copy is brought up to date from the thread's newest entry back to one that's here (entries never change once made,
// and their ids are the machine's own, so a transcript goes on where it was): as its run ends, by following the machine's
// thread lists while it's linked to, and all of them before it sleeps. Each pull is numbered as it begins, and is
// written in one transaction unless a later one has been: an older answer never writes over a newer.
import { isKept, keptId, PROJECTS, RpcError, type ImageStub, type Json, type ThreadCopy, type ThreadEnded, type ThreadId, type ThreadInfo } from '@superegotools/protocol'
import type { Copies, Store } from './parts.ts'

/** How a machine is asked, over its link. */
export type Ask = (method: string, params: unknown) => Promise<unknown>

/** How much of a thread's images is kept, as thumbnails: the newest. */
export const IMAGES_LIMIT = 40 * 1024 * 1024
/** How many entries an answered transcript starts with; older ones come with `thread.history`. */
const WINDOW = 100
/** How many threads are copied at once. */
const AT_ONCE = 3
/** The lists that together have every thread of a machine: one is in exactly one of them. */
const LISTS = [{}, { snoozed: true }, { hidden: true }, { hidden: true, snoozed: true }, { archived: true }, { archived: true, hidden: true }]
/** Those whose changes are told (`threads.watch`): an archived thread doesn't change. */
const WATCHED = LISTS.slice(0, 4)

type Entry = { id: number; kind: string; model?: { role?: string; content?: unknown }[] }
type View = { conversation: unknown; docs: Record<string, unknown> }
type Row = { machine: string; thread: string; info: string; view: string; pull: number; at: number; behind: string | null; ended: string | null; seen: number | null }
type Behind = { thread: ThreadId; why: string }

const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
/** Whether a thread's agent is at work or waits on the user: what keeps its machine up. */
export const isBusy = (thread: Pick<ThreadInfo, 'status'>) => thread.status.state === 'working' || thread.status.state === 'blocked'

/** Every thread of a machine, asked now, in every list: any that can't be read rejects. */
export async function allThreads(ask: Ask): Promise<ThreadInfo[]> {
  const lists = await Promise.all(LISTS.map((list) => ask('thread.list', list) as Promise<ThreadInfo[]>))
  // One that moved between lists as they were read is in two: told once, as last read.
  return [...new Map(lists.flat().map((thread) => [thread.id, thread])).values()]
}

export type CopyStore = ReturnType<typeof createCopies>

export function createCopies(store: Store) {
  let pulls = store.all<{ pull: number | null }>('SELECT max(pull) AS pull FROM copies')[0]?.pull ?? 0
  const rowOf = (machine: string, thread: string) => store.all<Row>('SELECT * FROM copies WHERE machine = ? AND thread = ?', machine, thread)[0]
  const copyOf = (row: Row): ThreadCopy => ({ at: row.at, ...(row.behind ? { behind: row.behind } : {}), ...(row.ended ? { ended: JSON.parse(row.ended) as ThreadEnded } : {}) })
  const infoOf = (row: Row): ThreadInfo => ({ ...JSON.parse(row.info) as ThreadInfo, copy: copyOf(row) })
  const found = (machine: string, thread: string) => {
    const row = rowOf(machine, thread)
    if (!row) throw new RpcError('not_found', `No thread ${thread}`)
    return row
  }
  const drop = (machine: string, thread: string) => {
    for (const table of ['copies', 'entries', 'images']) store.run(`DELETE FROM ${table} WHERE machine = ? AND thread = ?`, machine, thread)
  }
  const listeners = new Set<() => void>()
  /** Those kept for good changed: told once the transaction it's in is over. */
  const keptChanged = () => queueMicrotask(() => { for (const listener of listeners) listener() })
  /** Watches of thread lists let go of, until their machines have heard so. */
  const retired = new Set<string>()
  const plain = ({ copy: _copy, ...info }: ThreadInfo) => info

  /** Bring one thread's copy up to date, all of it. */
  async function pull(machine: string, info: ThreadInfo, ask: Ask): Promise<void> {
    const number = ++pulls
    const thread = info.id
    const { sub, value } = await ask('thread.watch', { thread }) as { sub: string; value: View & { entries: Entry[]; before?: number } }
    // Only its value was wanted. One that can't be let go of ends with the link.
    void ask('unwatch', { sub }).catch(() => {}) // (It says so there.)
    const newest = store.all<{ id: number | null }>('SELECT max(id) AS id FROM entries WHERE machine = ? AND thread = ?', machine, thread)[0]?.id ?? undefined
    let entries = value.entries
    // Whether the first of `entries` is the transcript's first.
    let whole = value.before === undefined
    let before = entries[0]?.id ?? (value.before !== undefined ? value.before + 1 : undefined)
    while (!whole && before !== undefined && (newest === undefined || before > newest)) {
      const page = await ask('thread.history', { thread, before, limit: 200 }) as { entries: Entry[]; more: boolean }
      entries = [...page.entries, ...entries]
      whole = !page.more
      // More, and none of it here: it can't be gone on from.
      if (!page.entries.length && page.more) throw new RpcError('invalid', `The transcript before entry ${before} couldn't be read`)
      before = page.entries[0]?.id ?? before
    }
    store.transaction(() => {
      // A later pull has been written: this one is older news.
      if ((rowOf(machine, thread)?.pull ?? 0) > number) return
      if (whole) {
        // Nothing comes before what was answered: what's here from before it was cleared goes.
        const first = entries[0]?.id ?? Number.MAX_SAFE_INTEGER
        store.run('DELETE FROM entries WHERE machine = ? AND thread = ? AND id < ?', machine, thread, first)
        store.run('DELETE FROM images WHERE machine = ? AND thread = ? AND entry < ?', machine, thread, first)
      }
      for (const entry of entries) store.run('INSERT OR REPLACE INTO entries (machine, thread, id, json) VALUES (?, ?, ?, ?)', machine, thread, entry.id, JSON.stringify(entry))
      const docs = Object.fromEntries(['pi.agent', 'pi.usage'].flatMap((kind) => value.docs[kind] ? [[kind, value.docs[kind]]] : []))
      store.run('INSERT OR REPLACE INTO copies (machine, thread, info, view, pull, at, behind, ended) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)',
        machine, thread, JSON.stringify(plain(info)), JSON.stringify({ conversation: value.conversation, docs } satisfies View), number, Date.now())
    })
    await images(machine, thread, entries, ask)
  }

  /**
   * The images of `entries` as thumbnails, the newest first: a newer one takes the place of the thread's oldest once they
   * don't all fit. One that can't be had is said, and left out.
   */
  async function images(machine: string, thread: string, entries: Entry[], ask: Ask) {
    let held = store.all<{ bytes: number | null }>('SELECT sum(length(data)) AS bytes FROM images WHERE machine = ? AND thread = ?', machine, thread)[0]?.bytes ?? 0
    for (const entry of [...entries].reverse()) {
      for (const [message, said] of (entry.model ?? []).entries()) {
        for (const [block, part] of (Array.isArray(said.content) ? said.content as Partial<ImageStub & { data: string }>[] : []).entries()) {
          if (part?.type !== 'image' || part.data !== undefined) continue
          if (store.all('SELECT 1 FROM images WHERE machine = ? AND thread = ? AND entry = ? AND message = ? AND block = ?', machine, thread, entry.id, message, block).length) continue
          const older = () => store.all<{ rowid: number; bytes: number }>('SELECT rowid, length(data) AS bytes FROM images WHERE machine = ? AND thread = ? AND entry < ? ORDER BY entry LIMIT 1', machine, thread, entry.id)[0]
          if (held >= IMAGES_LIMIT && !older()) return
          try {
            const image = await ask('image.read', { thread, image: { entry: entry.id, message, block }, thumbnail: true }) as { data: string; mimeType: string; width?: number; height?: number }
            const data = Buffer.from(image.data, 'base64')
            if (data.length > IMAGES_LIMIT) continue
            for (let oldest = older(); held + data.length > IMAGES_LIMIT && oldest; oldest = older()) {
              store.run('DELETE FROM images WHERE rowid = ?', oldest.rowid)
              held -= oldest.bytes
            }
            if (held + data.length > IMAGES_LIMIT) return
            // The thread cleared or forgotten meanwhile: its image has no entry any more.
            if (!store.all('SELECT 1 FROM entries WHERE machine = ? AND thread = ? AND id = ?', machine, thread, entry.id).length) continue
            store.run('INSERT OR REPLACE INTO images (machine, thread, entry, message, block, mime, width, height, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              machine, thread, entry.id, message, block, image.mimeType, image.width ?? null, image.height ?? null, data)
            held += data.length
          } catch (error) {
            console.error(`Copying an image of thread ${thread} (entry ${entry.id}):`, error)
          }
        }
      }
    }
  }

  const markBehind = (machine: string, info: ThreadInfo, why: string) => {
    if (rowOf(machine, info.id)) store.run('UPDATE copies SET behind = ? WHERE machine = ? AND thread = ?', why, machine, info.id)
    // Never copied: listed all the same, with nothing to read.
    else store.run('INSERT INTO copies (machine, thread, info, view, pull, at, behind, ended) VALUES (?, ?, ?, ?, 0, ?, ?, NULL)', machine, info.id, JSON.stringify(plain(info)), JSON.stringify({ conversation: null, docs: {} }), Date.now(), why)
  }

  /** Whether a copy has all there is of a thread, as far as its info says. */
  const current = (machine: string, info: ThreadInfo) => {
    const row = rowOf(machine, info.id)
    return row !== undefined && !row.behind && (JSON.parse(row.info) as ThreadInfo).activeAt === info.activeAt
  }

  /** What's said of a thread whose transcript is here as it is: its title, its status, archived since. */
  const note = (machine: string, info: ThreadInfo) => {
    const json = JSON.stringify(plain(info))
    if (json !== rowOf(machine, info.id)?.info) store.run('UPDATE copies SET info = ? WHERE machine = ? AND thread = ?', json, machine, info.id)
  }

  /**
   * Bring the copies of all of a machine's `threads` up to date, and drop those of threads there no longer are; the ones
   * that couldn't be, and why (each marked `behind`). `every`: archived ones that haven't changed are read again,
   * too. For the last copy before a deletion, while the machine's up anyway: an image that couldn't be had before may be had
   * now. Not as one goes to sleep, which it does often: an archived thread takes no more messages, so what's here is whole.
   */
  async function pullAll(machine: string, threads: ThreadInfo[], ask: Ask, { every = false }: { every?: boolean } = {}): Promise<Behind[]> {
    const behind: Behind[] = []
    const same = threads.filter((info) => !every && info.archived && current(machine, info))
    for (const info of same) note(machine, info)
    const waiting = threads.filter((info) => !same.includes(info))
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let info = waiting.shift(); info; info = waiting.shift()) {
        const thread = info
        await pull(machine, thread, ask).catch((error: unknown) => {
          console.error(`Copying thread ${thread.id} (${thread.title}):`, error)
          behind.push({ thread: thread.id, why: reason(error) })
          markBehind(machine, thread, reason(error))
        })
      }
    }))
    store.transaction(() => {
      const there = new Set(threads.map((thread) => thread.id))
      for (const { thread } of store.all<{ thread: string }>('SELECT thread FROM copies WHERE machine = ?', machine)) if (!there.has(thread)) drop(machine, thread)
    })
    return behind
  }

  /** The time for copying ran out: the threads that went on since they were last copied are behind. */
  const late = (machine: string, threads: ThreadInfo[], why: string) => store.transaction(() => { for (const info of threads) if (!current(machine, info)) markBehind(machine, info, why) })

  /**
   * Follow a machine's threads while it's linked to, copying each as its run ends (`changed` as their infos do), and its
   * projects (`projects`, as they are and with each change): it may stop at any moment, and is then known by these.
   * `heard` takes the link's notifications: true for one that was this one's own.
   */
  function follow(machine: string, ask: Ask, { changed, projects, failed }: { changed(): void; projects(value: Json): void; failed(error: unknown): void }) {
    let stopped = false
    const lists = new Map<string, ThreadInfo[]>()
    /** Let a watch there go: what it still tells until then is nobody's. One whose link went is gone with it. */
    const letGo = (sub: string) => {
      retired.add(sub)
      ask('unwatch', { sub }).catch(() => {}).finally(() => retired.delete(sub)) // (The link went, and the watch with it.)
    }
    /** Told before the watch it's of has answered: by its sub. */
    const early = new Map<string, ThreadInfo[]>()
    /** The watch of its projects, and what was told of them before it had answered. */
    let ofProjects: string | undefined
    const earlyProjects = new Map<string, Json>()
    const queue = new Map<ThreadId, ThreadInfo>()
    let running = 0
    const next = () => {
      while (!stopped && running < AT_ONCE && queue.size) {
        const [id, info] = queue.entries().next().value!
        queue.delete(id)
        running++
        void pull(machine, info, ask).catch((error: unknown) => {
          // Its link went, or it's being put to sleep: it's copied then, or once it's back.
          if (stopped) return
          console.error(`Copying thread ${id} (${info.title}):`, error)
          markBehind(machine, info, reason(error))
        }).finally(() => { running--; changed(); next() })
      }
    }
    const look = (threads: ThreadInfo[]) => {
      for (const info of threads) {
        if (current(machine, info)) note(machine, info)
        else if (info.status.state !== 'working') queue.set(info.id, info)
        // On disk from now, so it's true of what's here however this ends: its machine stopping, or this daemon.
        else if (!rowOf(machine, info.id)?.behind) markBehind(machine, info, 'It was working when its newest messages were last copied here')
      }
      next()
    }
    void (async () => {
      for (const list of WATCHED) {
        const { sub, value } = await ask('threads.watch', list) as { sub: string; value: ThreadInfo[] }
        if (stopped) return letGo(sub)
        lists.set(sub, early.get(sub) ?? value)
        look(lists.get(sub)!)
      }
      const { sub, value } = await ask('value.watch', { key: PROJECTS }) as { sub: string; value: Json }
      if (stopped) return letGo(sub)
      ofProjects = sub
      projects(earlyProjects.has(sub) ? earlyProjects.get(sub)! : value)
      earlyProjects.clear()
      changed()
      look((await Promise.all(LISTS.slice(4).map((list) => ask('thread.list', list) as Promise<ThreadInfo[]>))).flat())
    })().catch((error: unknown) => { if (!stopped) failed(error) })
    return {
      heard(method: string, params: unknown): boolean {
        if (method === 'value.changed') {
          const { sub, key, value } = params as { sub: string; key: string; value: Json }
          if (retired.has(sub)) return true
          if (ofProjects === undefined && key === PROJECTS) earlyProjects.set(sub, value)
          if (sub !== ofProjects) return false
          projects(value)
          return true
        }
        if (method !== 'threads.changed') return false
        const { sub, value } = params as { sub: string; value: ThreadInfo[] }
        if (retired.has(sub)) return true
        if (!lists.has(sub)) { if (lists.size < WATCHED.length) early.set(sub, value); return false }
        lists.set(sub, value)
        look(value)
        changed()
        return true
      },
      /** A thread there as last heard of. */
      info: (thread: ThreadId) => [...lists.values()].flat().find((info) => info.id === thread),
      /** Stop, and mark `behind` the copies of threads that went on since they were made (`why`, if it's to be said). */
      stop(why?: string) {
        if (!stopped) for (const sub of [...lists.keys(), ...ofProjects === undefined ? [] : [ofProjects]]) letGo(sub)
        stopped = true
        if (why) store.transaction(() => { for (const info of [...lists.values()].flat()) if (!current(machine, info)) markBehind(machine, info, why) })
      },
    }
  }

  const entriesOf = (machine: string, thread: string, before: number, limit: number) =>
    store.all<{ json: string }>('SELECT json FROM entries WHERE machine = ? AND thread = ? AND id < ? ORDER BY id DESC LIMIT ?', machine, thread, before, limit).map((row) => JSON.parse(row.json) as Entry).reverse()
  const before = (machine: string, thread: string, id: number) =>
    store.all<{ id: number | null }>('SELECT max(id) AS id FROM entries WHERE machine = ? AND thread = ? AND id < ?', machine, thread, id)[0]?.id ?? undefined

  /** The last thing its agent said, as `thread.lastAnswer` has it. */
  const answerOf = (machine: string, thread: string) => {
    for (const entry of entriesOf(machine, thread, Number.MAX_SAFE_INTEGER, 50).reverse()) {
      const message = entry.model?.[0]
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
      const said = (message.content as { type: string; text?: string }[]).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('').trim()
      if (said) return said
    }
    return undefined
  }

  const kept: Copies = {
    keep(machine, ended) {
      const daemon = store.all<{ daemon: string | null }>('SELECT daemon FROM machines WHERE id = ?', machine)[0]?.daemon
      // Never connected to: there's nothing of it here.
      if (!daemon) return
      keptChanged()
      store.transaction(() => {
        store.run('INSERT OR REPLACE INTO moved (machine, daemon) VALUES (?, ?)', machine, daemon)
        const rows = store.all<Row>('SELECT * FROM copies WHERE machine = ?', machine)
        const of = new Map(rows.map((row) => [row.thread, keptId({ machine: daemon, thread: row.thread })]))
        for (const row of rows) {
          const id = of.get(row.thread)!
          // An archived thread of this daemon's: nothing runs in it, and what extensions said of it, or showed beside it, was of its machine.
          const { facts: _facts, panes: _panes, pane: _pane, snoozed: _snoozed, unsnoozed: _unsnoozed, parent, ...info } = JSON.parse(row.info) as ThreadInfo
          const next: ThreadInfo = { ...info, id, archived: true, archivedAt: info.archivedAt ?? Date.now(), status: { state: 'idle' }, ...(parent && of.has(parent) ? { parent: of.get(parent)! } : {}) }
          drop('', id)
          store.run("UPDATE copies SET machine = '', thread = ?, info = ?, ended = ? WHERE machine = ? AND thread = ?", id, JSON.stringify(next), JSON.stringify(ended(row.thread)), machine, row.thread)
          for (const table of ['entries', 'images']) store.run(`UPDATE ${table} SET machine = '', thread = ? WHERE machine = ? AND thread = ?`, id, machine, row.thread)
        }
      })
    },
    forget(thread) {
      if (!isKept(thread)) throw new RpcError('invalid', `Thread ${thread} isn't one kept here alone`)
      found('', thread)
      store.transaction(() => drop('', thread))
      keptChanged()
    },
  }

  return {
    ...kept,
    pullAll, follow, late,
    /** Hear of the threads kept for good as there are more, or fewer. */
    onKept(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** The copies of a machine's threads (`''`: those kept for good), the newest made first. */
    threads: (machine: string) => store.all<Row>('SELECT * FROM copies WHERE machine = ?', machine).map(infoOf).sort((a, b) => b.createdAt - a.createdAt),
    info: (machine: string, thread: ThreadId) => { const row = rowOf(machine, thread); return row && infoOf(row) },
    /** What's kept of a thread of a machine that's gone (its link's id, or its daemon's), if it is. */
    keptOf(machine: string, thread: ThreadId): ThreadId | undefined {
      const daemon = store.all<{ daemon: string }>('SELECT daemon FROM moved WHERE machine = ?', machine)[0]?.daemon ?? machine
      const id = keptId({ machine: daemon, thread })
      return rowOf('', id) && id
    },
    /** A transcript as `thread.watch` gives it: its newest entries. */
    view(machine: string, thread: ThreadId) {
      const row = found(machine, thread)
      const view = JSON.parse(row.view) as View
      const entries = entriesOf(machine, thread, Number.MAX_SAFE_INTEGER, WINDOW)
      const older = entries.length ? before(machine, thread, entries[0]!.id) : undefined
      return { ...view, entries, ...(older !== undefined ? { before: older } : {}) }
    },
    /** Entries before one, as `thread.history` gives them. */
    history(machine: string, thread: ThreadId, from: number, limit = 50) {
      found(machine, thread)
      const entries = entriesOf(machine, thread, from, Math.min(Math.max(1, limit), 200))
      return { entries, more: entries.length > 0 && before(machine, thread, entries[0]!.id) !== undefined }
    },
    image(machine: string, thread: ThreadId, at: { entry: number; message: number; block: number }) {
      return store.all<{ mime: string; width: number | null; height: number | null; data: Uint8Array }>('SELECT mime, width, height, data FROM images WHERE machine = ? AND thread = ? AND entry = ? AND message = ? AND block = ?', machine, thread, at.entry, at.message, at.block)[0]
    },
    answer: answerOf,
    /**
     * The user looked at a copy: what it said was new to them isn't now. Whether that changed it. Its machine is told as
     * it's up (`seen`), if nothing newer is there by then: a pull that finds something forgets it.
     */
    see(machine: string, thread: ThreadId): boolean {
      const row = found(machine, thread)
      const { unsnoozed, snoozed, ...info } = JSON.parse(row.info) as ThreadInfo
      const state = info.status.state
      if (state !== 'done' && state !== 'error' && !unsnoozed && !snoozed) return false
      const next: ThreadInfo = { ...info, status: state === 'done' || state === 'error' ? { state: 'idle' } : info.status }
      const newest = before(machine, thread, Number.MAX_SAFE_INTEGER) ?? -1
      store.run('UPDATE copies SET info = ?, seen = ? WHERE machine = ? AND thread = ?', JSON.stringify(next), newest, machine, thread)
      return true
    },
    /** Tell a machine, up now, what the user saw of its threads here. */
    async tellSeen(machine: string, ask: Ask): Promise<void> {
      for (const { thread, seen } of store.all<{ thread: string; seen: number }>('SELECT thread, seen FROM copies WHERE machine = ? AND seen IS NOT NULL', machine)) {
        const { sub, value } = await ask('thread.watch', { thread }) as { sub: string; value: { entries: Entry[] } }
        void ask('unwatch', { sub }).catch(() => {}) // As in `pull`.
        if ((value.entries.at(-1)?.id ?? -1) === seen) await ask('thread.seen', { thread })
        store.run('UPDATE copies SET seen = NULL WHERE machine = ? AND thread = ? AND seen = ?', machine, thread, seen)
      }
    },
    /** One a message is held for that was never copied: there to be given it back with. */
    stub(machine: string, info: ThreadInfo, why: string) { if (!rowOf(machine, info.id)) markBehind(machine, info, why) },
    /** Drop what's here of a machine's threads: it was deleted with them. */
    drop(machine: string) { for (const table of ['copies', 'entries', 'images']) store.run(`DELETE FROM ${table} WHERE machine = ?`, machine) },
  }
}
