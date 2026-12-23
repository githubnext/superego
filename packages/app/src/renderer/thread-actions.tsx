// Pinning a thread, archiving it and bringing it back, and copying its ref, as buttons: in the title bar and the composer
// of an archived thread. (A phone's thread sheet has them as rows: thread-sheet.tsx.)
import { useEffect, useState } from 'react'
import type { HandoffDraftResult, ThreadInfo } from '@superegotools/protocol'
import { ArchiveIcon, ArrowCounterClockwiseIcon, AtIcon, Button, CheckIcon, IconButton, PushPinIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Dispatch } from './actions.tsx'
import { draftId, type ThreadDraft } from './history.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { takeBackInto, TooLarge } from './taking.ts'
import { useRegistry } from './registry.tsx'
import { sayFailure } from './sidebar/state.ts'
import { useProjects } from './state.tsx'
import { isPinned } from './pins.ts'
import { useShortcut } from './keys.ts'

/** Pins the thread to the top of the sidebar, or unpins it: filled while it's pinned. Only a thread the sidebar lists. */
export function PinButton({ machine, thread, className = '' }: { machine: MachineEntry; thread: ThreadInfo; className?: string }) {
  const dispatch = useRegistry().router.dispatch
  const pinned = isPinned(useProjects().pins, { machine: machine.id, thread: thread.id })
  if (thread.hidden || thread.archived) return null
  return (
    <IconButton variant="ghost" label={pinned ? 'Unpin' : 'Pin'} aria-pressed={pinned} className={`thread__pin ${pinned ? 'is-on' : ''} ${className}`}
      onClick={() => void dispatch(pinned ? 'thread.unpin' : 'thread.pin', { machine: machine.id, thread: thread.id }, { source: 'header' }).catch((error) => console.error(error))}>
      <PushPinIcon size={14} weight={pinned ? 'fill' : 'regular'} aria-hidden />
    </IconButton>
  )
}

/** Puts the thread away (⌘⇧E): out of its project, its worktree kept. Not an extension's own hidden thread. */
export function ArchiveButton({ machine, thread, className = '' }: { machine: MachineEntry; thread: ThreadInfo; className?: string }) {
  const dispatch = useRegistry().router.dispatch
  const keys = useShortcut('thread.archive', machine.id)
  if (thread.hidden) return null
  return (
    <IconButton variant="ghost" label="Archive" keys={keys} className={`thread__archive ${className}`} onClick={() => void dispatch('thread.archive', { thread: thread.id }, { machine: machine.id, source: 'header' }).catch((error: unknown) => sayFailure('Threads', `Couldn’t archive ${thread.title}`, error))}>
      <ArchiveIcon size={14} aria-hidden />
    </IconButton>
  )
}

/** Brings an archived thread back: into its project, with its worktree, taking messages again. */
export function UnarchiveButton({ machine, thread, className = '' }: { machine: MachineEntry; thread: ThreadInfo; className?: string }) {
  const dispatch = useRegistry().router.dispatch
  return (
    <Button className={`thread__unarchive ${className}`} onClick={() => void dispatch('thread.unarchive', { thread: thread.id }, { machine: machine.id, source: 'header' }).catch((error) => console.error(error))}>
      <ArrowCounterClockwiseIcon size={14} aria-hidden /> Unarchive
    </Button>
  )
}

/**
 * A draft on this computer that goes on from a thread whose machine went with it: from its branch (`ended.next`), with
 * what was said in the box, to change before it's sent. With nothing to go on from, an empty one in its project
 * (`folder`, here), for a message it never took.
 */
export async function draftAfter(dispatch: Dispatch, thread: ThreadInfo, folder?: string): Promise<ThreadDraft> {
  const next = thread.copy?.ended?.next
  if (!next) return { machine: 'local', ...(folder ? { cwd: folder } : {}), title: thread.title, heading: thread.title }
  const built = await dispatch('thread.handoffDraft', { thread: thread.id }, { machine: 'local', source: 'continue' }) as HandoffDraftResult
  return {
    ...next, machine: 'local', title: thread.title, heading: thread.title, prompt: built.prompt,
    handoff: { machine: 'local', thread: thread.id, title: thread.title, runtime: built.source.runtime, omitted: built.omitted },
  } as ThreadDraft
}

/** Go on from it, in a new thread. */
export const continueThread = async (dispatch: Dispatch, thread: ThreadInfo) => { await dispatch('thread.draft', await draftAfter(dispatch, thread), { source: 'continue' }) }

/**
 * Take back a message a thread kept here alone never took: in a draft that goes on from it, open once it's there. The
 * draft first: without one, the message stays where it is.
 */
export async function takeOnFrom(dispatch: Dispatch, thread: ThreadInfo, message: string, folder?: string) {
  const draft = await draftAfter(dispatch, thread, folder)
  const key = draftId(draft)
  const words = `draft.new.${key}`
  if (draft.prompt && !readLocalState(words, '', { shared: true })) setLocalState(words, draft.prompt, '', { shared: true })
  let large: unknown
  const back = await takeBackInto({ machine: 'local', thread: thread.id }, message, { words, files: key }, dispatch).catch((error: unknown) => { if (error instanceof TooLarge) { large = error; return undefined } throw error })
  if (large || back?.returned) await dispatch('thread.draft', draft, { source: 'continue' })
  if (large) sayFailure('Threads', `Took back a message of ${thread.title}`, large)
  return large ? undefined : back
}

export function ContinueButton({ thread, className = '' }: { thread: ThreadInfo; className?: string }) {
  const dispatch = useRegistry().router.dispatch
  const go = () => void continueThread(dispatch, thread).catch((error: unknown) => sayFailure('Threads', `Couldn’t continue ${thread.title}`, error))
  return <Button className={className} onClick={go}>Continue in new thread</Button>
}

/**
 * Puts the thread's ref on the clipboard, as an @ mention writes it (`@thread:42`, `@thread:workbox/42`): a check for a
 * moment once it's there, or says it couldn't.
 */
export function CopyRefButton({ machine, thread, className = '' }: { machine: MachineEntry; thread: ThreadInfo; className?: string }) {
  const dispatch = useRegistry().router.dispatch
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  // Each click keeps the feedback up for its full time, even mid-way through the last one's.
  const [click, setClick] = useState(0)
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), state === 'copied' ? 1200 : 2400)
    return () => clearTimeout(timer)
  }, [state, click])
  const copy = () => {
    setClick((n) => n + 1)
    dispatch('thread.copyRef', { machine: machine.id, thread: thread.id }, { source: 'header' })
      .then(() => setState('copied'), (error: unknown) => { console.error('Copying the thread ref failed', error); setState('failed') })
  }
  return (
    <IconButton variant="ghost" label={state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : 'Copy ref'}
      className={`thread__copy-ref ${state !== 'idle' ? `is-${state}` : ''} ${className}`} onClick={copy}>
      {state === 'copied' ? <CheckIcon size={14} weight="bold" aria-hidden /> : <AtIcon size={14} aria-hidden />}
    </IconButton>
  )
}
