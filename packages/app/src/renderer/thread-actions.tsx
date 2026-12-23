// Pinning a thread, archiving it and bringing it back, and copying its ref, as buttons: in the title bar and the composer
// of an archived thread. (A phone's thread sheet has them as rows: thread-sheet.tsx.)
import { useEffect, useState } from 'react'
import type { Attachment, HandoffDraftResult, ThreadInfo } from '@superegotools/protocol'
import { ArchiveIcon, ArrowCounterClockwiseIcon, AtIcon, Button, CheckIcon, IconButton, PushPinIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Dispatch } from './actions.tsx'
import { afterTyped } from './composer-items.ts'
import { draftId, type ThreadDraft } from './history.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { setDraftFiles } from './prompt-state.ts'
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
 * Goes on from a thread whose machine went with it, in a new one on this computer: a draft that starts from its branch
 * (`ended.next`), with what was said in the box, to change before it's sent; and `more`, a message it never took.
 */
export async function continueThread(dispatch: Dispatch, thread: ThreadInfo, more?: { text: string; files: Attachment[] }) {
  const next = thread.copy?.ended?.next
  if (!next) throw new Error(`There's nothing to go on from in ${thread.title}`)
  const built = await dispatch('thread.handoffDraft', { thread: thread.id }, { machine: 'local', source: 'continue' }) as HandoffDraftResult
  const draft = {
    ...next, machine: 'local', title: thread.title, heading: thread.title, prompt: built.prompt,
    handoff: { machine: 'local', thread: thread.id, title: thread.title, runtime: built.source.runtime, omitted: built.omitted },
  }
  if (more) {
    const key = draftId(draft as ThreadDraft)
    const box = `draft.new.${key}`
    setLocalState(box, afterTyped(readLocalState(box, '', { shared: true }) || built.prompt, [more.text]), '', { shared: true })
    setDraftFiles(key, (was) => [...was, ...more.files])
  }
  await dispatch('thread.draft', draft, { source: 'continue' })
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
