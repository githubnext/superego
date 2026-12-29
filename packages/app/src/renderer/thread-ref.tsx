// A thread named somewhere else: in a message ([title](thread:<id>)), a tool call, the title bar. It reads as the
// thread's title, kept current (archived or hidden too: the Superego agent's, as its threads' parent), and opens it: a click shows it, ⌘-click opens it in a pane beside the thread shown;
// or as `open` says, given one (a link handler's, to open it beside the thread the link is in).
import { useEffect, type MouseEvent, type ReactNode } from 'react'
import { threadPaneParams, type ThreadInfo } from '@superegotools/protocol'
import { StatusGlyph } from '@superegotools/ui'
import type { LinkProps } from './extension-api.ts'
import { createStore, type Store } from './local-state.ts'
import { ThreadCard } from './sidebar/card.tsx'
import { MachineWhere } from './machine-mark.tsx'
import { keyLabel } from './keys.ts'
import { useRegistry } from './registry.tsx'
import { useHidden, useMachines, useSelection, useThreads } from './state.tsx'

/**
 * A machine's archived threads, asked once for each set of threads it has in use (archiving or unarchiving one changes
 * that set; a status or title changing doesn't): every reference to a thread not in use shares the answer.
 */
type Archive = { ids: string; threads?: ThreadInfo[]; error?: string }
const archivedBy = new Map<string, Store<Archive | undefined>>()
function archiveOf(machine: string) {
  let store = archivedBy.get(machine)
  if (!store) {
    store = createStore<Archive | undefined>(`archive:${machine}`, undefined)
    archivedBy.set(machine, store)
  }
  return store
}

function useReferencedThread(machine: string, id: string) {
  const inUse = useThreads(machine)
  const hidden = useHidden(machine)
  const listed = inUse?.find((t) => t.id === id) ?? hidden?.find((t) => t.id === id)
  const ids = listed ? undefined : inUse?.map((t) => t.id).sort().join(' ')
  const store = archiveOf(machine)
  const archive = store.use()
  useEffect(() => {
    if (ids === undefined) return
    // Retry on a new reference (including a reopened card), not on the error update itself.
    const known = store.get()
    if (known?.ids === ids && !known.error) return
    const request = { ids }
    store.set(request)
    void window.superego.call(machine, 'thread.list', { archived: true }).then((threads) => {
      if (store.get() === request) store.set({ ids, threads: threads as ThreadInfo[] })
    }, (error) => {
      console.error('Archived threads:', machine, error)
      if (store.get() === request) store.set({ ids, error: `Couldn’t load archived threads: ${error instanceof Error ? error.message : String(error)}` })
    })
  }, [machine, id, ids, store])
  if (listed) return { thread: listed }
  if (!archive || archive.ids !== ids) return {}
  const thread = archive.threads?.find((t) => t.id === id)
  return { thread, error: archive.error, missing: !!archive.threads && !thread }
}

export function ThreadRefCard({ machine, id }: { machine: string; id: string }) {
  const entry = useMachines().find((m) => m.id === machine)
  const { thread, error, missing } = useReferencedThread(machine, id)
  if (error) return <span role="alert">{error}</span>
  if (entry && thread) return <ThreadCard machine={entry} thread={thread} />
  return !entry || missing ? `Thread ${id} not found` : 'Loading…'
}

/**
 * A link to a thread on `machine`, by id: its title (or `children`) and status, opening it when followed (`open`:
 * instead, `beside` with ⌘). `glyph={false}`: without its status glyph, where what it's in draws one of its own.
 */
export function ThreadRef({ machine, id, children, className = '', open: follow, glyph = true, withPreview }: {
  machine: string; id: string; children?: ReactNode; className?: string; open?: (beside: boolean) => void; glyph?: boolean; withPreview?: LinkProps['withPreview']
}) {
  const dispatch = useRegistry().router.dispatch
  const { selection } = useSelection()
  const machines = useMachines()
  const { thread, error } = useReferencedThread(machine, id)
  const open = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (follow) return follow(event.metaKey || event.ctrlKey)
    const beside = (event.metaKey || event.ctrlKey) && selection && !(selection.machine === machine && selection.thread === id)
      ? threadPaneParams(machines, selection.machine, machine, id) : undefined
    const done = beside
      ? dispatch('pane.open', { thread: selection!.thread, kind: 'thread', params: beside }, { machine: selection!.machine, source: 'thread link' })
      : dispatch('thread.select', { machine, thread: id }, { source: 'thread link' })
    void done.catch((error) => console.error(error))
  }
  const link = (
    <a href={`thread:${id}`} className={`thread-ref ${className}`} title={thread ? `${thread.title} (${keyLabel('mod+click')}: open in pane)` : `Thread ${id}`} onClick={open}>
      {thread && glyph && <StatusGlyph status={thread.status} quiet={thread.quiet} />}
      <span className="thread-ref__title">{thread?.title ?? children ?? `Thread ${id}`}</span>
    </a>
  )
  return <>{withPreview ? withPreview(link) : link}{error && <span role="alert"> {error}</span>}</>
}

/**
 * Where a thread was started from, as a link to that thread: its own machine's (`parent`), or one on another machine
 * (`parentAt`, a lead's lane there), named by that machine ("on Mac"), which opens it there. A machine the window doesn't
 * reach, plain words. None: it wasn't started by a thread.
 */
export function ParentRef({ machine, thread }: { machine: string; thread: Pick<ThreadInfo, 'parent' | 'parentAt'> }) {
  const machines = useMachines()
  const there = thread.parentAt && machines.find((m) => m.machine?.id === thread.parentAt!.machine)
  return (
    <span className="parent-ref">
      {thread.parent ? <ThreadRef machine={machine} id={thread.parent} />
        : !thread.parentAt ? null
        : !there ? 'a thread on another machine'
        : <><ThreadRef machine={there.id} id={thread.parentAt.thread} /> on <MachineWhere machine={there} /></>}
    </span>
  )
}

/** Whether a thread was started by another, here or on another machine: it has a `ParentRef`. */
export const hasParent = (thread: Pick<ThreadInfo, 'parent' | 'parentAt'>) => Boolean(thread.parent || thread.parentAt)
