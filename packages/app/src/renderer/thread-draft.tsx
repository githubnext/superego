// A thread not started yet (`useShell().draftThread`, the `thread.draft` window action): an empty conversation in the
// main area, on a machine, in a folder, with what it's to start with (a profile, a title). What's typed is kept with
// the draft (by what the draft is) until it's sent; sending starts the thread as New thread does (`thread.start`), with
// it as its first message, and the thread takes the draft's place once the window lists it: no empty frame between. Its
// screen says what it is (its heading, else its title, and the machine where that isn't this computer) and where (the
// folder, and the note whoever opened it gave). Beside Attach, the profile, model and thinking it starts with: the
// draft's own to begin with, picked anew, kept with it as what's typed is (under the same key: a draft is still the one
// it was opened as, whatever's picked), and sent as it starts. Picked to run as another profile, it's a thread like any
// other: headed with its title, not what its opener said of it. Under the composer, `draft.below`: what it might open
// with, sent by the draft's composer.
import { useEffect, useRef, useState } from 'react'
import type { Attachment, ThreadInfo } from '@superego/protocol'
import { Button } from '@superego/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { ComposerBox } from './composer-box.tsx'
import { ComposerProvider, type Composer } from './composer-view.tsx'
import { Slot } from './placement.tsx'
import type { ThreadDraft } from './history.ts'
import { useLocalState } from './local-state.ts'
import { startParams } from './NewThread.tsx'
import { NO_PROFILE, profileOf } from './profile-pick.tsx'
import { StartChips, useStartHow, type StartHow } from './start-how.tsx'
import { useRegistry } from './registry.tsx'
import { NoModel } from './Setup.tsx'
import { shortPath } from './short-path.ts'
import { useAllThreads, useDraft } from './state.tsx'

type Failure = { kind?: string; message: string }

/** How long a started thread may take to be listed before it's shown all the same (it's shown as soon as it is). */
const LISTED_WITHIN = 2000

/** A draft's own key: what's typed in it (`draft.new.…`) and what's picked (`draft.how.…`) are kept under it. */
const draftKey = (draft: ThreadDraft) => JSON.stringify([draft.machine, draft.cwd ?? '', draft.profile ?? '', draft.title ?? ''])

/** What a draft starts with until another's picked: its own. */
export const draftHow = (draft: ThreadDraft): StartHow => ({ profile: draft.profile ?? null, model: draft.model ?? null, thinking: draft.thinking ?? null })

/** What a draft is called: its title, else what it is. */
export const draftTitle = (draft: ThreadDraft) => draft.title?.trim() || 'New thread'

/** The draft in the main area: what it is and where, and the composer whose first message starts it. */
export function ThreadDraftView({ machine, draft }: { machine: MachineEntry | undefined; draft: ThreadDraft }) {
  const dispatch = useRegistry().router.dispatch
  const { started } = useDraft()
  const [text, setText] = useLocalState(`draft.new.${draftKey(draft)}`, '', { shared: true })
  const [picks, setPicks] = useLocalState(`draft.how.${draftKey(draft)}`, draftHow(draft), { shared: true })
  const [files, setFiles] = useState<Attachment[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Failure>()
  const input = useRef<HTMLTextAreaElement>(null)
  // The thread started, shown in the draft's place once the window lists it (or after a moment, whatever).
  const [made, setMade] = useState<string>()
  const threads = useAllThreads()
  const listed = Boolean(made && machine && threads[machine.id]?.some((t) => t.id === made))
  useEffect(() => {
    if (!made || !machine) return
    if (listed) return started({ machine: machine.id, thread: made })
    const timer = setTimeout(() => started({ machine: machine.id, thread: made }), LISTED_WITHIN)
    return () => clearTimeout(timer)
  }, [made, listed])
  const how = useStartHow({ machine: machine?.state === 'connected' ? machine : undefined, cwd: draft.cwd ?? '', how: picks, setHow: setPicks, source: 'draft', onError: (message) => setError({ message }) })
  if (!machine || machine.state !== 'connected') {
    return <div className="app__empty">{machine ? `${machine.label} isn't connected.` : `${draft.machine} isn't one of this window's machines.`}</div>
  }
  // Run as another profile than its own, it's a thread like any other: what its opener said of it doesn't hold.
  const own = picks.profile === (draft.profile ?? null)
  const heading = `${(own && draft.heading?.trim()) || draftTitle(draft)}${machine.id === 'local' ? '' : ` on ${machine.label}`}`
  const where = [draft.cwd && shortPath(draft.cwd), own && draft.note?.trim()].filter(Boolean).join(' · ')
  /** The profile it runs as: picked, else the folder's default (none while that isn't known). */
  const runs = profileOf(how.shownProfile, how.fallback)
  // The draft without its own picks; and as it's to start, with what's picked (for what's under it).
  const { profile: _profile, model: _model, thinking: _thinking, ...unpicked } = draft
  const starting: ThreadDraft = {
    ...unpicked, ...picks.profile && picks.profile !== NO_PROFILE ? { profile: picks.profile } : {},
    ...picks.model ? { model: picks.model } : {}, ...picks.thinking ? { thinking: picks.thinking } : {},
  }
  /** Start it with what's typed, or with `given` (a suggestion picked). */
  const send = async ({ allow = false, given }: { allow?: boolean; given?: string } = {}) => {
    // What the box holds now: a keypress straight after typing can come before the typing's render.
    const prompt = (given ?? input.current?.value ?? text).trim()
    if ((!prompt && !files.length) || busy) return
    setBusy(true)
    setError(undefined)
    try {
      if (allow && runs) await dispatch('profile.allow', { ...(draft.cwd ? { cwd: draft.cwd } : {}), name: runs }, { machine: machine.id, source: 'draft' })
      const created = await dispatch('thread.start', { ...how.params, ...startParams(unpicked, { prompt, attachments: files }) }, { machine: machine.id, source: 'draft' }) as ThreadInfo
      setText('')
      setPicks(draftHow(draft))
      setMade(created.id)
    } catch (failure) {
      console.error(`Starting ${draftTitle(draft)} on ${machine.label} failed`, failure)
      // A suggestion picked comes back in the box, to send again (allowed) or change.
      if (given !== undefined) setText(given)
      setError(failure as Failure)
      setBusy(false)
    }
  }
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
    <div className="thread-draft">
      <header className="thread-draft__head">
        <h1 className="thread-draft__title">{heading}</h1>
        {where && <p className="thread-draft__where superego-selectable">{where}</p>}
      </header>
      <ComposerBox className="thread-draft__composer new-thread__composer" where={{ machine, cwd: draft.cwd ?? '' }} text={text} setText={setText} files={files} setFiles={setFiles}
        inputRef={input} aria-label="Message" autoFocus placeholder={runs ? `Message ${runs}…` : 'What should it work on?'} disabled={busy}
        footer={{ start: <StartChips machine={machine} start={how} disabled={busy} /> }}
        onError={(message) => setError({ message })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void send()
          }
        }} />
      <div className="thread-draft__below">
        <ComposerProvider value={composer}>
          <Slot name="draft.below" props={{ machine, draft: starting }} />
        </ComposerProvider>
      </div>
      {how.profilesFailed && <p className="thread-draft__problem superego-selectable" role="alert">Couldn't list the profiles here: {how.profilesFailed.message}</p>}
      {how.modelsFailed && <p className="thread-draft__problem superego-selectable" role="alert">Couldn't list {machine.label}'s models: {how.modelsFailed.message}</p>}
      {error && (
        <div className="thread-draft__error superego-selectable" role="alert">
          {error.kind === 'no_model' ? <NoModel machine={machine} />
            : error.kind === 'model_unavailable' ? <NoModel machine={machine} said={error.message} />
            : <p>{error.message}</p>}
          {error.kind === 'profile_not_allowed' && <Button onClick={() => void send({ allow: true })}>Allow and start</Button>}
        </div>
      )}
    </div>
  )
}
