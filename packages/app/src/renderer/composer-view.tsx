// A thread's composer: what you type (a draft per thread) in the box (composer-box.tsx: files to send with it,
// completions extensions offer), and what you sent while the agent was busy, waiting its turn. What's drawn above it
// can take what's typed (`useComposerClaim`) or put words in it (`useComposer`).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { EntryRecord, InboxState } from '@earendil-works/pi-durable'
import { MESSAGE_ENTRY, type Json, type MessageOrigin, type ProfileRef, type Result, type ThreadInfo } from '@superegotools/protocol'
import { autoFocusOnOpen, ArrowDownIcon, ArrowElbowRightIcon, Button, ContextMenu, IconButton, ListIcon, Menu, useUnderFinger, XIcon } from '@superegotools/ui'
import { awake, keepWorking, useJob, useMachineJob } from './away.tsx'
import { isCancelled } from './away-threads.ts'
import { isLive, isReadable } from './machine-state.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { extensionCommands, useRegistry } from './registry.tsx'
import { sentWithIn, shownPanes } from './lookups.ts'
import { withWaking } from './waking-panes.ts'
import { Slot } from './placement.tsx'
import { Answering } from './waiting.tsx'
import { NoModel } from './Setup.tsx'
import { choiceDigit, keyLabel } from '../shared/shortcuts.ts'
import { useShortcut } from './keys.ts'
import { useLocalState } from './local-state.ts'
import { splitMessage } from './attachments.ts'
import { readSent } from './composer.ts'
import { threadTarget } from './sidebar/drop.ts'
import { ask, begin, takeOff } from './attempts.ts'
import { sentFrom } from './hand-over.ts'
import { unkeptNote, useDraftFiles } from './prompt-state.ts'
import { ComposerBox, useAttachmentReads, SendButton } from './composer-box.tsx'
import { useComposerDictation } from './composer-dictation.tsx'
import { extractPanePaths, extractRecentTexts } from './dictation-lingo.ts'
import { dismissSent, dismissTarget, restoreTarget, selectionsNow, useComposerTarget, viewToSend } from './pane-target.ts'
import { localFocus } from './pane-focus.ts'
import { givenBackSelection } from './pane-reference.tsx'
import { afterTyped, composerItems, focusTaken, insertWords, takeInserted, hasStart, takeStart, takeWritten, setComposerItems, useComposerItems, useFocusAsked, withWords } from './composer-items.ts'
import { commandIn, type CommandName } from './slash-commands.ts'
import type { ComposerCommand } from './composer.ts'
import { ArchiveFailed } from './clear-thread.ts'
import { giveBack, onGivenBack, takeBack } from './returned.ts'
import { has } from './client.ts'
import { backToComposer, navStop, stopKey, upFromComposer } from './message-nav.ts'
import { ProfileSwitch } from './profile-pick.tsx'
import { ContinueButton, UnarchiveButton } from './thread-actions.tsx'
import { ThreadModelChips } from './thread-model.tsx'
import type { Message } from './transcript.tsx'

/**
 * Something above the composer that wants what is typed: an answer to a question, say. The newest claim wins. `keyDown`
 * sees the composer's keys first (with what's typed) and returns true for those it took: picking an option, say.
 */
export type ComposerClaim = { draftKey?: string; placeholder: string; label?: string; disabled?: boolean; submit(text: string): Promise<unknown>; keyDown?(event: KeyboardEvent, text: string): boolean }
const ClaimContext = createContext<{ register(claim: ComposerClaim): () => void; touch(): void }>({ register: () => () => {}, touch: () => {} })

/** While mounted (and given a claim), the composer's text goes to `claim.submit` instead of the thread. */
export function useComposerClaim(claim: ComposerClaim | undefined) {
  const { register, touch } = useContext(ClaimContext)
  const latest = useRef(claim)
  latest.current = claim
  useEffect(() => {
    if (!claim) return
    return register({
      ...(claim.draftKey ? { draftKey: claim.draftKey } : {}),
      get placeholder() { return latest.current?.placeholder ?? '' },
      get label() { return latest.current?.label },
      get disabled() { return latest.current?.disabled },
      submit: (text) => latest.current!.submit(text),
      keyDown: (event, text) => latest.current?.keyDown?.(event, text) ?? false,
    })
  }, [Boolean(claim), claim?.draftKey, register])
  useEffect(() => {
    if (claim) touch()
  }, [Boolean(claim), claim?.placeholder, claim?.label, claim?.disabled, touch])
}

/** The composer, to what's above it (`composer.above`): what's typed, and ways to put words in it. */
export type Composer = {
  text: string
  /** Replace what's typed with `text`, ready to send or change. */
  fill(text: string): void
  /** Send `text` now, as if typed and sent: a command runs, what's attached goes with it, and it comes back if it fails. */
  send(text: string): void
  /**
   * Offer `messages` in the empty composer: ←/→ pick one (shown as the placeholder), ⏎ sends it, ⇥ puts it in the box
   * to change. ⌃1–⌃9 send the first nine, from the prompt or anywhere else in the thread's view. Undefined (or none)
   * offers nothing.
   */
  suggest(messages: string[] | undefined): void
  /** Which offered message is picked, while the composer offers them. */
  picked: number | undefined
}
const ComposerContext = createContext<Composer>({ text: '', fill() {}, send() {}, suggest() {}, picked: undefined })
/** The composer to what's drawn by it: a thread's, or a draft's (thread-draft.tsx). */
export const ComposerProvider = ComposerContext.Provider

/** The composer of the thread this is drawn above (or of the draft it's under, in `draft.below`). */
export const useComposer = () => useContext(ComposerContext)

/** A prompt's transcript: the thread it's under. */
const transcriptOf = (prompt: Element) => prompt.closest('.dock')?.parentElement?.querySelector<HTMLElement>(':scope > .thread__scroll')

/**
 * What you sent while the agent was busy, waiting its turn: a row each over the composer, shown as soon as it's sent,
 * saying when it goes in (a steer after the current step, a follow-up when the agent is done), and taken back with ×.
 * A follow-up can be sent now: it becomes a steer (`thread.steer`). Yours can be taken back to change (Edit): its words
 * and files back in the composer, after what's typed. Placed, it becomes an entry in the transcript like any other.
 * Each is a stop for ↑ and ↓ from the composer (message-nav.ts), taking e, ⏎ and ⌫ there; and has those in a menu.
 */
function Queued({ machine, thread, inbox, onError, onTaken }: { machine: MachineEntry; thread: ThreadInfo; inbox: InboxState | undefined; onError(message: string): void; onTaken(): void }) {
  const items = (inbox?.items ?? []).filter((item) => item.mode !== 'write')
  if (!items.length) return null
  const firstFollowUp = items.find((item) => item.mode === 'followUp')
  return (
    <div className="dock__queued">
      {items.map((item) => (
        <QueuedRow key={String(item.id)} machine={machine} thread={thread} item={item} onError={onError} onTaken={onTaken}
          when={item.mode === 'steer' ? 'Steers after this step' : item === firstFollowUp ? 'Queued · next' : 'Queued'} />
      ))}
    </div>
  )
}

type Waiting = Exclude<InboxState['items'][number], { mode: 'write' }>

function QueuedRow({ machine, thread, item, when, onError, onTaken }: {
  machine: MachineEntry; thread: ThreadInfo; item: Waiting; when: string; onError(message: string): void; onTaken(): void
}) {
  const registry = useRegistry()
  const dispatch = registry.router.dispatch
  const content = item.content as Message['content']
  // Its words as the transcript will show them: without what extensions put in it (a selection, a skill named).
  const { text, files } = splitMessage(readSent(sentWithIn(registry, { machine: machine.id, thread }), typeof content === 'string' ? [{ type: 'text', text: content }] : content).rest)
  const words = text.trim().split('\n')[0] || (files.length === 1 ? files[0]!.name : `${files.length} files`)
  const origin = item.entry?.kind === MESSAGE_ENTRY ? ((item.entry as { data?: MessageOrigin }).data ?? {}) : undefined
  // Yours to change: not another thread's or an extension's, and with a daemon that gives it back.
  const editable = Boolean(origin && !origin.by && !origin.from) && has(machine, 'withdraw-returned')
  const submission = String(item.id)
  const call = (id: 'thread.withdraw' | 'thread.steer') => dispatch(id, { thread: thread.id, submission }, { machine: machine.id, source: 'composer' })
  const act = (id: 'thread.withdraw' | 'thread.steer', row?: HTMLElement) => {
    if (row) backToComposer(row)
    call(id).catch((error) => { console.error(error); onError((error as Error).message) })
  }
  /** Taken back to change: its words and files in the composer, after what's typed (returned.ts), the caret after them. */
  const edit = async () => {
    try {
      const withdrawn = await call('thread.withdraw') as Result<'thread.withdraw'>
      if (withdrawn?.status !== 'withdrawn' || !withdrawn.returned) {
        onError(withdrawn?.status === 'placed' ? 'That message went in already: it\'s in the transcript.' : 'That message isn\'t waiting any more.')
        return
      }
      giveBack(machine.id, thread.id, [withdrawn.returned])
      onTaken()
    } catch (error) {
      console.error('Taking a queued message back to edit failed', error)
      onError((error as Error).message)
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = stopKey(event), row = event.currentTarget
    if (key === 'e' && editable) { event.preventDefault(); void edit() }
    else if (key === 'enter' && item.mode === 'followUp') { event.preventDefault(); act('thread.steer', row) }
    else if (key === 'backspace' || key === 'delete') { event.preventDefault(); act('thread.withdraw', row) }
  }
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>
        <div className="queued-row" {...navStop} aria-label={`Waiting: ${words}`} onKeyDown={onKeyDown}>
          <ListIcon size={13} aria-hidden />
          <span className="queued-row__text" title={text}>{words}</span>
          <span className="queued-row__when">{when}</span>
          {/* In its place while it's reached (app.css). */}
          <span className="queued-row__when queued-row__keys" aria-hidden>{[editable && `${keyLabel('e')} Edit`, item.mode === 'followUp' && `${keyLabel('enter')} Send now`, `${keyLabel('backspace')} Take back`, keyLabel('escape')].filter(Boolean).join(' · ')}</span>
          {item.mode === 'followUp' && (
            <IconButton variant="ghost" label="Send now" className="queued-row__action queued-row__now" onClick={() => act('thread.steer')}>
              <ArrowElbowRightIcon size={12} aria-hidden />
            </IconButton>
          )}
          <IconButton variant="ghost" label="Take back" className="queued-row__action queued-row__remove" onClick={() => act('thread.withdraw')}>
            <XIcon size={11} aria-hidden />
          </IconButton>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Popup className="queued-row__menu">
        {editable && <Menu.Item hint={keyLabel('e')} onClick={() => void edit()}>Edit</Menu.Item>}
        {item.mode === 'followUp' && <Menu.Item hint={keyLabel('enter')} onClick={() => act('thread.steer')}>Send now</Menu.Item>}
        <Menu.Item hint={keyLabel('backspace')} onClick={() => act('thread.withdraw')}>Take back</Menu.Item>
      </ContextMenu.Popup>
    </ContextMenu.Root>
  )
}

/**
 * The panes on screen beside the composer's thread, by id: in its row of columns, not behind another (stacked) or under
 * a maximized one, and at least partly in the window.
 */
function visibleColumns(box: HTMLElement | null): string[] {
  const row = box?.closest('.panes')
  if (!row) return []
  const width = box!.ownerDocument.defaultView?.innerWidth ?? 0
  return [...row.querySelectorAll<HTMLElement>(':scope > .panes__column[data-column]:not(.panes__column--thread):not(.is-behind):not(.is-covered)')].flatMap((column) => {
    const rect = column.getBoundingClientRect()
    return rect.width > 0 && rect.right > 0 && rect.left < width ? [column.dataset.column!] : []
  })
}

/**
 * A thread's composer, docked under its transcript; `onJump`, offered while scrolled away from the end, goes back down;
 * `onSent` hears a message of its own taken, while the thread's still shown.
 */
export function ComposerView({ machine, thread, busy, inbox, entries, onJump, onSent }: { machine: MachineEntry; thread: ThreadInfo; busy: boolean; inbox: InboxState | undefined; entries?: readonly EntryRecord[]; onJump?: () => void; onSent: () => void }) {
  const promptKeys = useShortcut('focus.prompt')
  const dispatch = useRegistry().router.dispatch
  const [claims, setClaims] = useState<ComposerClaim[]>([])
  const [, bumpClaim] = useState(0)
  const claimApi = useMemo(() => ({
    register: (claim: ComposerClaim) => {
      setClaims((list) => [...list, claim])
      return () => setClaims((list) => list.filter((c) => c !== claim))
    },
    touch: () => bumpClaim((n) => n + 1),
  }), [])
  const claim = claims.at(-1)
  const claimed = Boolean(claim)
  // A draft per thread, kept until it's sent: switching threads or reloading doesn't lose it.
  // A pending answer is neither the message in progress nor another card's answer.
  const draft = claim?.draftKey ? `answer.${machine.id}.${claim.draftKey}` : `draft.${machine.id}.${thread.id}`
  const [text, setText] = useLocalState(draft, '', { shared: true })
  const [error, setError] = useState<{ kind?: string; message: string }>()
  // Kept apart from `error` so background model-catalog refreshes never overwrite or clear send/drop errors.
  const [modelError, setModelError] = useState<string>()
  /** What `/reload` said it did, in the empty box until the next message. */
  const [reloaded, setReloaded] = useState<string>()
  useEffect(() => { setModelError(undefined); setReloaded(undefined) }, [machine.id, thread.id])
  const input = useRef<HTMLTextAreaElement>(null)
  /** The box takes the keyboard, the caret at `caret` (else after what it holds), once what was just put in it is drawn. */
  const focusAt = (caret?: number) => requestAnimationFrame(() => {
    const box = input.current
    if (!box) return
    box.focus()
    box.setSelectionRange(caret ?? box.value.length, caret ?? box.value.length)
  })
  // Archived, it can be read, not written to, until it's brought back (the Unarchive button where Send would be).
  const archived = Boolean(thread.archived)
  // Its machine being put away, or that asking, it takes nothing till that's over.
  // (The whole machine's: its other threads take nothing meanwhile either.) Failed, it's kept as it's written to.
  const found = useMachineJob(machine.id)
  const putAway = machine.owner ? found : undefined
  const archiving = putAway && putAway.job.state !== 'failed' ? putAway.job : undefined
  // A start given up, listed for what's left of it: there's no thread to write to.
  const startJob = useJob(machine.id, thread.id)
  const givenUp = isCancelled(thread, startJob)
  const disabled = !isReadable(machine) || archived || Boolean(archiving) || givenUp
  // Kept here alone, its machine gone: it can't be brought back, but its work can be gone on with.
  const ended = thread.copy?.ended
  // Opened, it takes the keyboard while the thread is its focused column (not from a dialog open over it); a pane
  // focused, that pane does (panes.tsx).
  const registry = useRegistry()
  const paned = withWaking(machine.id, thread)
  const paneFocused = shownPanes(registry, { machine: machine.id, thread: paned }).some((pane) => pane.id === localFocus(machine.id, paned))
  useEffect(() => { if (autoFocusOnOpen(input.current) && !paneFocused) input.current?.focus() }, [thread.id])
  // Files going with the next message: picked, dropped on the composer or pasted into it.
  const target = threadTarget(machine.id, thread.id)
  const reads = useAttachmentReads(target)
  const [files, setFiles] = useDraftFiles(target)
  // Which thread's box this is now: none once it's not drawn.
  const sent = sentFrom({ machine: machine.id, thread: thread.id })
  const at = useRef<string | undefined>(undefined)
  useEffect(() => { at.current = sent; return () => { at.current = undefined } }, [sent])
  // What panes put in it (an element picked in a page), kept for the thread while the window's open; put in, it takes
  // the keyboard.
  const where = useMemo(() => ({ machine: machine.id, thread: thread.id }), [machine.id, thread.id])
  const items = useComposerItems(where)
  const focusAsked = useFocusAsked(where)
  // Lines selected beside the thread in this window, to go with the next message unless taken off (pane-target.ts).
  const paneTarget = useComposerTarget(where, thread.panes)
  const withView = has(machine, 'pane-view')
  useEffect(() => {
    if (!focusAsked && !(!claimed && hasStart(where))) return
    const box = input.current
    let typed = box?.value ?? text, caret: number | undefined
    // Words put in from elsewhere (Inspect mode's identifiers, a pane's mention) go where the caret was left, a space
    // either side; the caret after them.
    const inserted = takeInserted(where)
    if (inserted.length) ({ text: typed, caret } = insertWords(typed, box?.selectionStart ?? typed.length, box?.selectionEnd ?? typed.length, inserted.join(' ')))
    // Words to send again or change (a sent message reused, one forked to write again): after what's typed, the caret after them.
    const written = takeWritten(where)
    if (written.length) { typed = afterTyped(typed, written); caret = typed.length }
    // Not while the box holds an answer: that's another message's start, for when the answer is given.
    const start = claimed ? undefined : takeStart(where)
    if (start && !typed.trim()) { typed = start; caret = typed.length }
    if (caret !== undefined) {
      setText(typed)
      focusAt(caret)
    }
    box?.focus()
    focusTaken(where)
  }, [focusAsked, where, claimed])
  // Messages you'd queued, given back as the thread was stopped from this window: after what's typed, each its own
  // paragraph, in order, their files with them. Their words as the transcript shows them: without what extensions
  // put in (a skill named) or the files' tags. The lines the last went with, selected beside the thread, the target again.
  useEffect(() => {
    const take = () => {
      const returned = takeBack(machine.id, thread.id)
      if (!returned.length) return
      const readers = sentWithIn(registry, { machine: machine.id, thread })
      const words = returned.map(({ content }) => {
        const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content
        return splitMessage(readSent(readers, blocks).rest).text.trim()
      })
      setText((typed) => afterTyped(typed, words))
      setFiles((was) => [...was, ...returned.flatMap((message) => message.attachments)])
      const selection = returned.map(({ content }) => givenBackSelection(content, thread)).findLast(Boolean)
      if (selection) restoreTarget({ machine: machine.id, thread: thread.id }, selection)
      const gone = returned.flatMap((message) => message.gone ?? [])
      if (gone.length) setError({ message: `Couldn't bring back ${gone.join(', ')}: ${gone.length === 1 ? 'it was' : 'they were'} sent with a message you'd queued.` })
    }
    take()
    return onGivenBack(take)
  }, [machine.id, thread.id])

  // While the agent works, ⏎ steers it (the message joins the running work after its current step) and ⌃⏎ queues
  // the message for when it's done.
  // What an extension above offers, picked from with ←/→ while the box is empty, and what it puts in.
  const [offers, setOffers] = useState<{ messages: string[]; picked: number }>({ messages: [], picked: 0 })
  const offering = !claim && !text && !busy && offers.messages.length > 0
  const suggested = offering ? offers.messages[offers.picked] : undefined
  // ⏎ sends what's suggested; under a finger there's no ⏎ to press (the suggestion's chip is tapped), so no hint of it.
  const finger = useUnderFinger()
  const suggest = useCallback((messages: string[] | undefined) => setOffers({ messages: messages ?? [], picked: 0 }), [])
  // The latest `send` (set once it's defined below), for what's handed out earlier: the composer, the ⌃1–⌃9 keys.
  const sendRef = useRef<typeof send>(null!)
  const composer = useMemo<Composer>(() => ({
    text,
    fill(next) {
      setText(next)
      focusAt()
    },
    send(next) { void sendRef.current('steer', next) },
    suggest,
    picked: offering ? offers.picked : undefined,
  }), [text, setText, suggest, offering, offers.picked])

  /**
   * Send what the box holds (`typed`: a suggestion picked instead, or what an extension's command handed back to send,
   * `plain`: as a message, not read as a command again).
   */
  const send = async (whenBusy: 'steer' | 'followUp' = 'steer', typed?: string, plain = false) => {
    if (reads.blocked() || claim?.disabled) return
    // What the box holds now: a keypress straight after typing can come before the typing's render.
    const value = (typed ?? input.current?.value ?? text).trim()
    const sending = claim ? [] : files
    const sendingItems = claim ? [] : items
    const attachments = [...sending, ...sendingItems.flatMap((item) => item.files)]
    if (!value && !attachments.length && !sendingItems.some((item) => item.words)) return
    // A command runs instead: `/clear` with what's typed after it and what goes with it, `/compact` with what's typed,
    // `/archive`, `/reload`, an extension's with what's typed.
    const found = claim || plain ? undefined : commandIn(value, thread, extensionCommands(registry, machine.id, thread))
    if (found && typeof found.command === 'object') return runCommand(found.command, found.rest, value, whenBusy)
    setReloaded(undefined)
    const command = found as { command: CommandName; rest: string } | undefined
    if (command?.command === 'compact') return compact(value, command.rest)
    if (command?.command === 'archive') return archive(value, command.rest)
    if (command?.command === 'reload') return reload(value, command.rest)
    setText('')
    if (!claim) setFiles([])
    if (sendingItems.length) setComposerItems(where, [])
    setError(undefined)
    setModelError(undefined)
    let attempt: string | undefined
    try {
      if (claim) { await claim.submit(value); return }
      // What this window shows beside the thread goes with it, as it is now: the selection pinned to this message.
      const view = withView && isLive(machine, thread) ? viewToSend(where, thread.panes, visibleColumns(input.current)) : undefined
      const upTo = selectionsNow()
      // On record until its own answer comes (attempts.ts): what follows may take a while.
      if (!command) attempt = begin(sent, {
        machine: machine.id, method: 'thread.send',
        params: { thread: thread.id, text: withWords(sendingItems, value), ...(busy ? { whenBusy } : {}), ...(view ? { view: view as unknown as Json } : {}) },
      }, attachments, { box: target })
      if (putAway?.job.state === 'failed') {
        await keepWorking(dispatch, putAway)
        focusAt()
      }
      if (command?.command === 'clear') {
        // A new thread like this one in its place, sent the rest and the files.
        const prompt = withWords(sendingItems, command.rest)
        await dispatch('thread.clear', { machine: machine.id, thread: thread.id, ...prompt ? { prompt } : {}, ...attachments.length ? { attachments } : {} }, { source: 'composer' })
        return
      }
      // Nobody answered, it's at the thread's end, to send again (unsent.tsx); refused with another thread shown by now, too.
      if (!await ask(dispatch, attempt!, 'composer', { gone: () => at.current !== sent })) return
      if (at.current === sent) onSent()
      // Sent with it: off the composer until another is selected, as is every other selection then (one made since stays).
      if (view?.selection) dismissSent(where, upTo)
    } catch (error) {
      if (command) console.error('Clearing the thread failed', error)
      // Its machine couldn't be kept, before it went: it's in the box again.
      if (attempt) takeOff(attempt)
      // What was typed comes back to try again; but a thread started over took it with it, though this one stays.
      if (!(error instanceof ArchiveFailed)) {
        setText((typed) => typed ? afterTyped(value, [typed]) : value)
        if (!claim) setFiles((files) => [...sending, ...files])
        if (sendingItems.length) setComposerItems(where, [...sendingItems, ...composerItems(where)])
      }
      console.error(`Writing to ${thread.title} failed`, error)
      setError(claim || !unkeptNote(target) ? error as { kind?: string; message: string } : { message: `${(error as Error).message}${unkeptNote(target)}` })
    }
  }
  /**
   * Run an extension's command (`/schedule in 30m …`) with what follows its name; what it hands back to send goes as a
   * message. If it can't run, what's typed comes back, and why it couldn't shows under the box.
   */
  const runCommand = async (command: ComposerCommand, rest: string, typed: string, whenBusy: 'steer' | 'followUp') => {
    setText('')
    setError(undefined)
    try {
      const result = await command.run(rest, { machine, thread })
      if (result && typeof result.send === 'string') await send(whenBusy, result.send, true)
    } catch (error) {
      console.error(`The command /${command.name} failed`, error)
      setText((now) => now || typed)
      setError({ message: error instanceof Error ? error.message : String(error) })
    }
  }
  /** Compact the thread's conversation (`/compact`), `instructions` saying what to keep; what's typed back if it can't. */
  const compact = async (typed: string, instructions: string) => {
    setText('')
    setError(undefined)
    try {
      await awake(dispatch, machine, 'composer')
      await dispatch('thread.compact', { thread: thread.id, ...instructions ? { instructions } : {} }, { machine: machine.id, source: 'composer' })
    } catch (error) {
      console.error('Compacting the thread failed', error)
      setText((now) => now || typed)
      setError(error as { kind?: string; message: string })
    }
  }
  /** Archive the thread (`/archive`); what's typed back if it can't, or if words follow it (they'd be lost). */
  const archive = async (typed: string, rest: string) => {
    if (rest) { setError({ message: '/archive takes nothing after it: send the rest first, or take it out.' }); return }
    setText('')
    setError(undefined)
    try {
      await dispatch('thread.archive', { thread: thread.id }, { machine: machine.id, source: 'composer' })
    } catch (error) {
      console.error('Archiving the thread failed', error)
      setText((now) => now || typed)
      setError(error as { kind?: string; message: string })
    }
  }
  /**
   * Load the thread's profile again (`/reload`), on its machine, as `superego extension reload` does; the window loads its
   * UI again with it (useProfileUi). Done, the box says so until the next message; what loaded with problems says them.
   */
  const reload = async (typed: string, rest: string) => {
    if (rest) { setError({ message: '/reload takes nothing after it: send the rest first, or take it out.' }); return }
    const profile = thread.profile!
    setText('')
    setError(undefined)
    try {
      await awake(dispatch, machine, 'composer')
      const { name, problems } = await dispatch('profile.reload', { cwd: profile.dir, name: profile.name }, { machine: machine.id, source: 'composer' }) as ProfileRef & { problems?: string[] }
      if (problems?.length) setError({ message: `Reloaded ${name}, with problems: ${problems.join('; ')}` })
      else setReloaded(`Reloaded ${name}`)
    } catch (error) {
      console.error('Reloading the profile failed', error)
      setText((now) => now || typed)
      setError(error as { kind?: string; message: string })
    }
  }
  sendRef.current = send
  // ⌃1–⌃9 (Alt+1–9 off macOS: choiceKeys) send that offer, wherever the focus is in this thread's view (its column and the panes beside it).
  const numbered = offering ? offers.messages : undefined
  useEffect(() => {
    if (!numbered) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      const digit = choiceDigit(event)
      const message = digit === undefined ? undefined : numbered[digit - 1]
      if (!message || event.defaultPrevented || event.repeat) return
      const view = input.current?.closest('.panes') ?? input.current?.closest('.thread')
      if (event.target !== document.body && !(event.target instanceof Node && view?.contains(event.target))) return
      event.preventDefault()
      void sendRef.current('steer', message)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [numbered])
  const abort = () => dispatch('thread.stop', { thread: thread.id }, { machine: machine.id, source: 'composer' })
  /** A project's profile the thread runs, changed (or found where its own moved): allowed as it is now, then sent. */
  const allowAndSend = async (name: string) => {
    try {
      await dispatch('profile.allow', { cwd: thread.cwd, name }, { machine: machine.id, source: 'composer' })
      await send()
    } catch (e) { setError(e as { kind?: string; message: string }) }
  }
  const sendable = Boolean(text.trim()) || (!claim && (files.length > 0 || items.length > 0))
  const lingo = useMemo(() => ({
    cwd: thread.cwd,
    threadTitle: thread.title,
    recentMessages: extractRecentTexts(entries),
    panePaths: extractPanePaths(thread.panes),
  }), [thread.cwd, thread.title, entries, thread.panes])
  const dictation = useComposerDictation({
    resetKey: `${machine.id}/${thread.id}`,
    text,
    disabled: disabled || reads.pending || Boolean(claim?.disabled),
    lingo,
    onAutoSend: (combined) => { void sendRef.current('steer', combined) },
    onError: (message) => setError({ message }),
  })
  const primaryAction = archived
    ? ended ? ended.next && <ContinueButton thread={thread} className="composer__unarchive" />
      : <UnarchiveButton machine={machine} thread={thread} className="composer__unarchive" />
    : busy && !claim
      ? sendable && (
        <Button variant="primary" className="composer__steer" title={`Steer (${keyLabel('enter')})`} disabled={disabled || reads.pending || dictation.active} onClick={() => void send()}>
          <ArrowElbowRightIcon size={13} weight="bold" aria-hidden />Steer
        </Button>
      )
      : (
        <SendButton label={claim ? (claim.label ?? 'Answer') : 'Send'} disabled={disabled || reads.pending || !sendable || Boolean(claim?.disabled) || dictation.active} onClick={() => void send()} />
      )
  const composerAction = !archived && dictation.button
    ? <>{dictation.button}{primaryAction}</>
    : primaryAction
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (claim?.keyDown?.(event, text)) { event.preventDefault(); return }
    // ↑ from the empty box, or its very start: up to the messages waiting their turn, then the ones you sent (message-nav.ts).
    if (!claim && upFromComposer(event)) return
    if (suggested && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const by = event.key === 'ArrowRight' ? 1 : -1
        setOffers((o) => ({ ...o, picked: (o.picked + by + o.messages.length) % o.messages.length }))
        return
      }
      if (event.key === 'Tab') { event.preventDefault(); composer.fill(suggested); return }
      if (event.key === 'Enter') { event.preventDefault(); void send('steer', suggested); return }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(event.ctrlKey ? 'followUp' : 'steer') }
    if (event.key === 'Escape' && busy) { event.preventDefault(); void abort() }
    // Esc otherwise leaves the prompt for the thread above it: to read, and scroll from the keyboard.
    else if (event.key === 'Escape') { event.preventDefault(); transcriptOf(event.currentTarget)?.focus({ preventScroll: true, focusVisible: true }) }
  }
  const composerError = error && (
    error.kind === 'no_model' ? <NoModel machine={machine} back={{ machine: machine.id, thread: thread.id }} />
      // Its profile gone from under it: another picked for it.
      : error.kind === 'profile_missing' ? <ProfileSwitch machine={machine.id} thread={thread} onSwitched={() => void send()} />
      : error.kind === 'profile_not_allowed' && thread.profile ? <>{error.message} <Button disabled={reads.pending} onClick={() => void allowAndSend(thread.profile!.name)}>Allow and send</Button></>
      : error.message
  )
  return (
    <ClaimContext.Provider value={claimApi}>
    <ComposerContext.Provider value={composer}>
    {/* The box holds the words and one button at their end: Send, Steer or Answer, one key, ⏎ (Unarchive, archived). */}
    <ComposerBox reads={reads} className="dock" shortcut={promptKeys} where={{ machine, cwd: thread.cwd, thread }} text={text} setText={setText} files={files} setFiles={setFiles}
      items={items} onRemoveItem={(id) => setComposerItems(where, composerItems(where).filter((item) => item.id !== id))}
      {...(paneTarget && withView && !claim ? { target: { selection: paneTarget, onRemove: () => dismissTarget(where, thread.panes) } } : {})}
      open={!claim} disabled={disabled} inputRef={input} onKeyDown={onKeyDown} onSubmit={(typed) => void send('steer', typed)}
      onError={(message) => setError({ message })}
      placeholder={archived ? 'Archived: read only' : givenUp ? 'Not started' : archiving ? `${archiving.state === 'running' ? archiving.title : archiving.what === 'archive' ? 'Archiving' : 'Deleting'}…` : machine.state === 'needs-login' ? 'Sign in to reply' : disabled ? `${machine.label} is ${machine.state}` : claim ? claim.placeholder : reloaded ?? (busy ? 'Steer the agent…' : suggested ? (finger ? suggested : `${suggested}  ${keyLabel('enter')}`) : 'Reply…')}
      error={(composerError || modelError) && (
        composerError && modelError
          ? <span className="composer__errors"><span>{composerError}</span><span>{modelError}</span></span>
          : (composerError ?? modelError)
      )}
      overlay={dictation.overlay}
      action={composerAction}
      // Under the box, quietly: attach and model/thinking controls at the left; while the agent works, Queue and Stop at the
      // right, then what extensions put there (`composer.footer`).
      footer={!archived && {
        start: !claim && (
          <ThreadModelChips machine={machine} thread={thread} busy={busy} disabled={disabled || !isLive(machine, thread)}
            onError={(message) => setModelError(message)} onClearError={() => setModelError(undefined)} />
        ),
        end: <>
          {busy && !claim && sendable && (
            <Button variant="ghost" className="dock__action composer__queue" disabled={disabled || reads.pending} onClick={() => void send('followUp')}>
              <ListIcon size={13} aria-hidden />Queue<kbd>{keyLabel('ctrl+enter')}</kbd>
            </Button>
          )}
          {busy && (
            <Button variant="ghost" className="dock__action composer__stop" onClick={() => void abort()}>
              <span className="composer__stop-mark" aria-hidden />Stop<kbd>{keyLabel('escape')}</kbd>
            </Button>
          )}
          <Slot name="composer.footer" props={{ machine, thread }} />
        </>,
      }}>
      {/* Over the box: back to the end, when you've scrolled away from it. */}
      <div className="dock__bar">
        {onJump && (
          <Button className="dock__pill dock__jump" onClick={onJump}>
            <ArrowDownIcon size={13} aria-hidden />
            Jump to bottom
          </Button>
        )}
      </div>
      {!archived && <Queued machine={machine} thread={thread} inbox={inbox} onError={(message) => setError({ message })} onTaken={() => focusAt()} />}
      <div className="dock__above">
        <Slot name="composer.above" props={{ machine, thread }} />
        {/* What the composer answers, joined to it: under whatever else waits above it. */}
        <Answering />
        {dictation.ribbon}
      </div>
    </ComposerBox>
    </ComposerContext.Provider>
    </ClaimContext.Provider>
  )
}
