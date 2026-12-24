// A thread not started yet (`useShell().draftThread`, the `thread.draft` window action): an empty conversation in the
// main area, on a machine, in a folder, with what it's to start with (a profile, a title). What's typed is kept with
// the draft (by what the draft is) until it's sent; sending starts the thread as New thread does (`thread.start`), with
// it as its first message (⏎, or Send at the box's end as a thread's composer has it), and the thread takes the draft's
// place once the window lists it: no empty frame between. Its screen says what it is (its heading, else its title, and
// the machine where that isn't this computer) and where (the folder, and the note whoever opened it gave). Beside
// Attach, the profile, model and thinking it starts with: the draft's own to begin with, picked anew, kept with it as
// what's typed is (under the same key: a draft is still the one it was opened as, whatever's picked), and sent as it
// starts. Picked to run as another profile, it's a thread like any other: headed with its title, not what its opener
// said of it. Under the composer, `draft.below`: what it might open with, sent by the draft's composer. First beside
// Attach, the machine (machine-pick.tsx): in a project, any with a folder of it; picked, the draft moves there, into
// the project's folder on it, as another draft (its key's the machine's too), in its place, with what's typed, attached
// and the profile picked carried over (the model and thinking are that machine's to say), and without its opener's
// note, which spoke of where it was. Among the machines, a place this computer offers (places.ts: "New cloud VM"): the
// draft stays on this computer, `place` with it, its line what the place says a thread there starts from; its start is a
// thread of this computer's at once, which becomes the real one.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { type Attachment, type Project, type ThreadInfo } from '@superegotools/protocol'
import { Button } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { ComposerBox, useAttachmentReads, SendButton } from './composer-box.tsx'
import { ComposerProvider, type Composer } from './composer-view.tsx'
import { Slot } from './placement.tsx'
import { draftId, type ThreadDraft } from './history.ts'
import { setLocalState, useLocalState } from './local-state.ts'
import { isLive, isReadable, nounOf, resting } from './machine-state.ts'
import { folderHere, usePlace, usePlaces } from './places.ts'
import { moveAttempts } from './attempts.ts'
import { UnsentStarts } from './unsent.tsx'
import { setDraftFiles, unkeptNote, useDraftFiles } from './prompt-state.ts'
import { afterTyped } from './composer-items.ts'
import { isOnce, startOnce } from './start-once.ts'
import { startParams } from './NewThread.tsx'
import { NO_PROFILE, profileOf } from './profile-pick.tsx'
import { pickedModel, StartChips, StartSummary, useStartHow, type StartHow } from './start-how.tsx'
import { useRegistry } from './registry.tsx'
import { NoModel } from './Setup.tsx'
import { shortPath } from './short-path.ts'
import { conversationOn } from './sidebar/conversation.ts'
import { draftMachines, MachineMenu } from './machine-pick.tsx'
import { useAllProjects, useAllThreads, useDraft, useMachines, type Selection } from './state.tsx'

type Failure = { kind?: string; message: string }
/** The first message, as it was sent: whether its profile's allowed with it, and what was picked in place of what's typed. */
type First = { prompt: string; allow: boolean; given?: string }

/**
 * How long a started thread may take to be listed before the draft says so, with a way to open it all the same. Until
 * then it stays on screen, starting: the window never shows a thread it doesn't list (an empty main area).
 */
const LISTED_WITHIN = 8000

/**
 * A draft's own key: what's typed in it (`draft.new.…`), what's picked (`draft.how.…`) and the files attached
 * (`draft.files.…`) are kept under it. Which draft it is (`draftId`), not what's picked in it since.
 */
const draftKey = (draft: ThreadDraft) => draftId(draft)
/** The branch a worktree of its own starts from, where the draft says one (`ThreadEnded.next`). */
const baseOf = ({ options }: ThreadDraft) => { const base = (options?.worktrees as { base?: unknown } | undefined)?.base; return typeof base === 'string' ? base : undefined }
/** What it's started from (attempts.ts). */
const startKey = (draft: ThreadDraft) => `start.${draftKey(draft)}`

/**
 * `draft` on another machine (`to`): in its folder there, else none (a folder of one machine isn't another's); without
 * its opener's note, which spoke of where it was. Or at a `place`, from the folder given on this computer.
 */
export function movedDraft(draft: ThreadDraft, to: { machine: Pick<MachineEntry, 'id'>; cwd?: string; place?: string; online?: boolean }): ThreadDraft {
  const { note: _note, cwd: _cwd, place: _place, handoff, ...rest } = draft
  return {
    ...rest,
    machine: to.machine.id,
    ...(to.cwd ? { cwd: to.cwd } : {}),
    ...(to.place ? { place: to.place } : {}),
    ...(handoff ? { handoff: { ...handoff, machine: handoff.machine ?? draft.machine } } : {}),
  }
}

/**
 * What's kept with `from` (typed, attached, picked) moves to `to`, another draft's key, over what that had; the model
 * and thinking go back to the machine's. `from` keeps nothing: back there, it's carried back.
 */
function carry(from: ThreadDraft, to: ThreadDraft, { text, files, picks }: { text: string; files: Attachment[]; picks: StartHow }) {
  const was = draftKey(from)
  const now = draftKey(to)
  if (was === now) return
  const shared = { shared: true }
  setLocalState(`draft.new.${now}`, text, '', shared)
  setLocalState(`draft.new.${was}`, '', '', shared)
  setLocalState(`draft.how.${now}`, { profile: picks.profile, model: null, thinking: null }, draftHow(to), shared)
  setLocalState(`draft.how.${was}`, draftHow(from), draftHow(from), shared)
  setDraftFiles(now, files)
  setDraftFiles(was, [])
}

/**
 * The live conversation a project's empty conversation (`leadDraft`: `conversation`, in its folder, on its conversation
 * profile) has been overtaken by: its machine's project of the draft's folder names one there that the window lists
 * (started from another window, the CLI, or this draft left before its thread was listed). Starting the draft then
 * would start a second. A draft that isn't the project's conversation (not `conversation`, another profile) is a
 * thread like any.
 */
export function leadSince(draft: ThreadDraft, daemon: string | undefined, projects: readonly Project[] | undefined, threads: readonly ThreadInfo[] | undefined): { project: Project; thread: ThreadInfo } | undefined {
  if (!draft.cwd || !daemon) return undefined
  const project = projects?.find((p) => p.paths.includes(draft.cwd!))
  if (!project || !draft.conversation || draft.profile !== project.conversationProfile) return undefined
  const named = conversationOn(project, daemon)
  const thread = named ? threads?.find((t) => t.id === named) : undefined
  return thread ? { project, thread } : undefined
}

/** What a draft starts with until another's picked: its own. */
export const draftHow = (draft: ThreadDraft): StartHow => ({ profile: draft.profile ?? null, model: draft.model ?? null, thinking: draft.thinking ?? null })

/** What a draft is called: its title, else what it is. */
export const draftTitle = (draft: ThreadDraft) => draft.title?.trim() || 'New thread'

/**
 * The draft on a sheet, as a thread is (app.css): wide, a rounded sheet inset on the window's ground, so the title bar
 * and the side are one chrome around it and the thread that takes its place is drawn where it was.
 */
function DraftSheet({ children }: { children: ReactNode }) {
  return <div className="sheet sheet--page thread-draft__sheet">{children}</div>
}

/** The draft in the main area: what it is and where, and the composer whose first message starts it. */
export function ThreadDraftView({ machine, draft }: { machine: MachineEntry | undefined; draft: ThreadDraft }) {
  const dispatch = useRegistry().router.dispatch
  const { started, moved } = useDraft()
  const [text, setText] = useLocalState(`draft.new.${draftKey(draft)}`, '', { shared: true })
  const [picks, setPicks] = useLocalState(`draft.how.${draftKey(draft)}`, draftHow(draft), { shared: true })
  const reads = useAttachmentReads(draftId(draft))
  const [files, setFiles] = useDraftFiles(draftKey(draft))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Failure>()
  const input = useRef<HTMLTextAreaElement>(null)
  /** What's on its way, shown in the box until it's known what became of it: on record, no longer the draft's. */
  const [sending, setSending] = useState<{ text: string; files: Attachment[] }>()
  const drawn = useRef<string | undefined>(undefined)
  useEffect(() => { drawn.current = draftKey(draft); return () => { drawn.current = undefined } }, [draftKey(draft)])
  // The thread started, shown in the draft's place once the window lists it; not listed a while on, said so here.
  const [made, setMade] = useState<Selection>()
  const [unlisted, setUnlisted] = useState(false)
  const threads = useAllThreads()
  const projects = useAllProjects()
  // Where it could start instead: in a project, the machines with a folder of it (those out of reach as last heard).
  const machines = useMachines()
  const everywhere = useAllProjects({ offline: true })
  const choices = draftMachines(draft.machine, draft.cwd, machines, everywhere)
  // And the places besides, for its folder on this computer; the one it's to start at, if one's picked.
  const here = folderHere(draft, everywhere)
  const { places, error: placesFailed, again: askPlaces } = usePlaces(here)
  const place = usePlace(draft.place, here, places)
  /** Move it to another machine, or a place: another draft, in its place, with what's typed, attached and picked. */
  const move = (to: Parameters<typeof movedDraft>[1]) => {
    const next = movedDraft(draft, to)
    carry(draft, next, { text: input.current?.value ?? text, files, picks })
    moveAttempts(startKey(draft), startKey(next))
    moved(next)
  }
  /** Wake a machine that sleeps, as it's picked or written to; why it couldn't be, said as the draft's failure. */
  const wake = (id: string) => void dispatch('machine.wake', { id }, { machine: 'local', source: 'draft' }).catch((failure: Failure) => {
    console.error(`Waking ${id} failed`, failure)
    notWoken(failure)
  })
  const notWoken = (failure: Failure) => {
    setError(failure)
    if (!waitingNow.current) return
    waitingNow.current = undefined
    setWaiting(undefined)
    setBusy(false)
  }
  // The machine beside Attach (and wherever it can't start here): where there's another to pick.
  const where = (value: MachineEntry) => choices.some((c) => c.machine.id !== value.id) || places.length > 0 || place
    ? <MachineMenu choices={choices} value={value} disabled={busy} places={places} place={place} onOpen={askPlaces}
        onChange={(to) => { move(to); if (to.machine.state === 'asleep') wake(to.machine.id) }}
        onPlace={(to) => { if (here) move({ machine: { id: 'local' }, cwd: here.cwd, place: to.id }) }} />
    : null
  const listed = Boolean(made && threads[made.machine]?.some((t) => t.id === made.thread))
  useEffect(() => {
    if (!made || !machine) return
    if (listed) return started(made)
    const timer = setTimeout(() => {
      console.warn(`${draftTitle(draft)} started on ${machine.label} (${made.thread}), but it isn't listed after ${LISTED_WITHIN / 1000} s`)
      setUnlisted(true)
    }, LISTED_WITHIN)
    return () => clearTimeout(timer)
  }, [made, listed])
  // A lead draft whose machine has a lead now (not the one this draft started): open that instead.
  const since = made || !machine || place ? undefined : leadSince(draft, machine.machine?.id, projects[machine.id], threads[machine.id])
  const how = useStartHow({
    machine: isReadable(machine) ? machine : undefined,
    cwd: draft.cwd ?? '',
    // At a place it's a thread like any, not the project's conversation: on the default profile there, as New thread's.
    how: place && draft.conversation && picks.profile === (draft.profile ?? null) ? { ...picks, profile: null } : picks,
    setHow: setPicks,
    source: 'draft',
    conversation: Boolean(draft.conversation) && !place,
    place,
    onError: (message) => setError({ message }),
  })
  // Clear an earlier start error when switching drafts or changing picks.
  useEffect(() => { setError(undefined) }, [draftKey(draft), picks.profile, picks.model, picks.thinking])
  // A project's conversation is the machine's to start: sent to one that sleeps, it waits until it's up.
  const [waiting, setWaiting] = useState<First>()
  const waitingNow = useRef<First>(undefined)
  const startRef = useRef<(first: First) => Promise<void>>(async () => {})
  const wasWaking = useRef(false)
  useEffect(() => {
    if (!waiting) { wasWaking.current = false; return }
    if (machine?.state === 'waking') { wasWaking.current = true; return }
    // Asleep still, until its wake is under way; asleep again, it couldn't be woken.
    if (machine?.state === 'asleep') { if (wasWaking.current) notWoken({ message: machine.sleep?.problem ?? `${machine.label} couldn't be woken` }); return }
    if (!isLive(machine)) return notWoken({ message: `${machine?.label ?? draft.machine} isn't connected` })
    waitingNow.current = undefined
    setWaiting(undefined)
    void startRef.current(waiting)
  }, [waiting, machine?.state])
  if (!machine || !isReadable(machine)) {
    return (
      <DraftSheet><div className="app__empty thread-draft--away">
        <p>{machine ? `${machine.label} isn't connected.` : `${draft.machine} isn't one of this window's machines.`}</p>
        {machine && where(machine)}
      </div></DraftSheet>
    )
  }
  if (since) {
    return (
      <DraftSheet><div className="thread-draft thread-draft--since">
        <p className="thread-draft__since">{since.project.name}'s conversation on {machine.label} has started</p>
        <div className="thread-draft__since-actions">
          <Button variant="primary" onClick={() => started({ machine: machine.id, thread: since.thread.id })}>Open</Button>
          {where(machine)}
        </div>
      </div></DraftSheet>
    )
  }
  // Run as another profile than its own, it's a thread like any other: what its opener said of it doesn't hold.
  // An editable sibling handoff keeps its heading and disclosure card even when the user switches destination runtime.
  const own = picks.profile === (draft.profile ?? null)
  const handoff = draft.handoff
  const handoffMachine = handoff ? (handoff.machine ?? draft.machine) : undefined
  const heading = handoff
    ? `${draft.heading?.trim() || `Handoff from ${handoff.title}`}${machine.id === 'local' ? '' : ` on ${machine.label}`}`
    : `${(own && draft.heading?.trim()) || draftTitle(draft)}${machine.id === 'local' ? '' : ` on ${machine.label}`}`
  // At a place, what it starts from, as the place says; asked, a line kept for it.
  const at = place ? place.description?.note ?? (place.error ? '' : '\u00a0')
    : [draft.cwd && shortPath(draft.cwd), baseOf(draft) && `from ${baseOf(draft)}`, !handoff && own && draft.note?.trim()].filter(Boolean).join(' · ')
  const omittedParts = handoff?.omitted ? [
    handoff.omitted.attachments > 0 && `${handoff.omitted.attachments} ${handoff.omitted.attachments === 1 ? 'attachment' : 'attachments'}`,
    handoff.omitted.images > 0 && `${handoff.omitted.images} ${handoff.omitted.images === 1 ? 'image' : 'images'}`,
    handoff.omitted.truncated && 'earlier messages',
  ].filter(Boolean) as string[] : []
  const canResetHandoff = Boolean(handoff && draft.prompt !== undefined && text !== draft.prompt)
  /** The profile it runs as: picked, else the folder's default (none while that isn't known). */
  const runs = profileOf(how.shownProfile, how.fallback)
  // A project's conversation is the project: messaged by its name, its profile no chip of its own (naming.md).
  const placeholder = draft.conversation ? `Message ${draftTitle(draft)}…` : runs ? `Message ${runs}…` : 'What should it work on?'
  // The draft without its own picks; and as it's to start, with what's picked (for what's under it).
  const { profile: _profile, model: _model, thinking: _thinking, ...unpicked } = draft
  const starting: ThreadDraft = {
    ...unpicked, ...picks.profile && picks.profile !== NO_PROFILE ? { profile: picks.profile } : {},
    ...picks.model ? { model: picks.model } : {}, ...picks.thinking ? { thinking: picks.thinking } : {},
  }
  /** Start it with what's typed, or with `given` (a suggestion picked). */
  const send = async ({ allow = false, given }: { allow?: boolean; given?: string } = {}) => {
    if (reads.blocked() || how.blocked) return
    // What the box holds now: a keypress straight after typing can come before the typing's render.
    const prompt = (given ?? input.current?.value ?? text).trim()
    if ((!prompt && !files.length) || busy) return
    setBusy(true)
    setError(undefined)
    const first: First = { prompt, allow, ...(given !== undefined ? { given } : {}) }
    if (draft.conversation && !place && resting(machine)) {
      waitingNow.current = first
      setWaiting(first)
      if (machine.state === 'asleep') wake(machine.id)
      return
    }
    await startIt(first)
  }
  /** The start itself, the draft busy with it already. */
  const startIt = async ({ prompt, allow, given }: First) => {
    // At a place, or on a machine that sleeps, the start is this computer's until it's a thread there.
    const at = place?.id ?? (resting(machine) ? machine.id : undefined)
    try {
      if (allow && runs) await dispatch('profile.allow', { ...(draft.cwd ? { cwd: draft.cwd } : {}), name: runs }, { machine: machine.id, source: 'draft' })
      // A project's conversation at a place is a thread like any, called what it's about; what extensions here were to do is not for there.
      const { options: _options, title, ...bare } = unpicked
      const start = place ? { ...bare, ...(title && !draft.conversation ? { title } : {}) } : unpicked
      const on = at ? machines.find((m) => m.id === 'local')! : machine
      const params = { ...how.params, ...startParams(start, { prompt }), ...(draft.conversation && !place ? { conversation: true } : {}), ...(at ? { place: at } : {}) }
      const key = draftKey(draft)
      const starting = startOnce(dispatch, { key: startKey(draft), box: key, on, params, files, made: { draft, how: picks, ...pickedModel(how) }, source: 'draft', gone: () => drawn.current !== key })
      const once = isOnce(on, params)
      if (once) { setSending({ text: prompt, files }); setText(''); setFiles([]) }
      const started = await starting.catch((error: unknown) => {
        if (once) { setText((typed) => afterTyped(prompt, [typed])); setFiles((was) => [...files, ...was]) }
        throw error
      }).finally(() => setSending(undefined))
      // Nobody knows: it's listed here, to ask again.
      if (!started) { how.refresh(); return setBusy(false) }
      if (!once) { setText(''); setFiles([]) }
      setPicks(draftHow(draft))
      setMade(started)
    } catch (failure) {
      console.error(`Starting ${draftTitle(draft)} on ${machine.label} failed`, failure)
      // A suggestion picked comes back in the box, to send again (allowed) or change.
      if (given !== undefined) setText(given)
      setError(unkeptNote(draftKey(draft)) ? { message: `${(failure as Failure).message}${unkeptNote(draftKey(draft))}` } : failure as Failure)
      how.refresh()
      setBusy(false)
    }
  }
  startRef.current = startIt
  // Send, at the box's end as a thread's composer has it: lit once there's something to start it with.
  const sendable = Boolean(text.trim()) || files.length > 0
  // The composer to what's under it (`draft.below`): sending starts the thread. It offers nothing in its placeholder
  // (`suggest`): what's under it shows its own.
  const composer: Composer = {
    text,
    fill: (given) => { setText(given); input.current?.focus() },
    send: (given) => void send({ given }),
    suggest() {},
    picked: undefined,
  }
  return (
    <DraftSheet><div className={`thread-draft ${handoff ? 'thread-draft--handoff' : ''}`}>
      <header className="thread-draft__head">
        <h1 className="thread-draft__title">{heading}</h1>
        {at && <p className="thread-draft__where superego-selectable">{at}</p>}
      </header>
      {handoff && (
        <section className="thread-draft__handoff" aria-label="Handoff details">
          <div className="thread-draft__handoff-head">
            <span className="thread-draft__handoff-source">
              {handoff.runtime}{handoff.at !== undefined ? ' · up to selected message' : ''}{' · '}
              <button type="button" className="thread-draft__handoff-link"
                onClick={() => void dispatch('thread.select', { machine: handoffMachine!, thread: handoff.thread }, { source: 'draft' }).catch((err) => console.error(err))}>
                Open original
              </button>
            </span>
            {canResetHandoff && (
              <Button variant="ghost" className="thread-draft__handoff-reset" onClick={() => { setText(draft.prompt!); input.current?.focus() }}>
                Reset text
              </Button>
            )}
          </div>
          <p className="thread-draft__handoff-body">
            Only this message goes to the new thread. The original thread stays untouched; its history, attachments, panes, browser state, and agent session do not transfer.
          </p>
          {omittedParts.length > 0 && (
            <p className="thread-draft__handoff-omitted">Left out: {omittedParts.join(', ')}.</p>
          )}
        </section>
      )}
      <ComposerBox reads={reads} className="thread-draft__composer new-thread__composer" where={{ machine, cwd: draft.cwd ?? '' }} text={sending?.text ?? text} setText={setText} files={sending?.files ?? files} setFiles={setFiles}
        inputRef={input} aria-label="Message" autoFocus placeholder={placeholder} disabled={busy}
        action={<SendButton disabled={busy || reads.pending || !sendable || how.blocked} onClick={() => void send()} />}
        footer={{ start: <>{where(machine)}<StartChips machine={machine} start={how} disabled={busy} profile={!draft.conversation} place={Boolean(place)} /></> }}
        onError={(message) => setError({ message })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void send()
          }
        }} />
      <StartSummary start={how} className="thread-draft__summary" />
      <div className="thread-draft__below">
        <ComposerProvider value={composer}>
          <Slot name="draft.below" props={{ machine, draft: starting }} />
        </ComposerProvider>
      </div>
      <UnsentStarts from={startKey(draft)} going={!sending} onStarted={(started) => { setBusy(true); setMade(started) }}
        onBack={(words, back) => { setText((typed) => afterTyped(words, [typed])); setFiles((was) => [...back.files, ...was]) }} />
      {made && (unlisted
        ? <div className="thread-draft__unlisted" role="status">
            <p className="superego-selectable">Started, but not listed yet: {made.thread}</p>
            <Button onClick={() => started(made)}>Open</Button>
          </div>
        : <p className="thread-draft__starting" role="status">Starting…</p>)}
      {waiting && <p className="thread-draft__starting" role="status">Waking {nounOf(machine)}…</p>}
      {place?.error && <p className="thread-draft__problem superego-selectable" role="alert">Couldn't ask what {place.info?.label ?? 'it'} starts with: {place.error.message}</p>}
      {placesFailed && <p className="thread-draft__problem superego-selectable" role="alert">Couldn't list the other places to start: {placesFailed.message}</p>}
      {how.profilesFailed && <p className="thread-draft__problem superego-selectable" role="alert">Couldn't list the profiles here: {how.profilesFailed.message}</p>}
      {how.modelsFailed && <p className="thread-draft__problem superego-selectable" role="alert">Couldn't list {machine.label}'s models: {how.modelsFailed.message}</p>}
      {how.resolveError && <p className="thread-draft__problem superego-selectable" role="alert">Couldn't check how this thread will start: {how.resolveError.message}</p>}
      {!error && how.blocked && how.unavailable && (
        <div className="thread-draft__error superego-selectable" role="alert">
          {how.unavailable.kind === 'no_model' ? <NoModel machine={machine} />
            : how.unavailable.kind === 'model_unavailable' ? <NoModel machine={machine} said={how.unavailable.message} />
            : <p>{how.unavailable.message}{how.unavailable.hint ? ` ${how.unavailable.hint}` : ''}</p>}
        </div>
      )}
      {error && (
        <div className="thread-draft__error superego-selectable" role="alert">
          {error.kind === 'no_model' ? <NoModel machine={machine} />
            : error.kind === 'model_unavailable' ? <NoModel machine={machine} said={error.message} />
            : <p>{error.message}</p>}
          {error.kind === 'profile_not_allowed' && <Button disabled={reads.pending} onClick={() => void send({ allow: true })}>Allow and start</Button>}
        </div>
      )}
    </div></DraftSheet>
  )
}
