// A thread not started yet (`useShell().draftThread`, the `thread.draft` window action): an empty conversation in the
// main area, on a machine, in a folder, with what it's to start with (a profile, a title). What's typed is kept with
// the draft (by what the draft is) until it's sent; sending starts the thread as Home does (`startThread`), with it as
// its first message, and the thread takes the draft's place once the window lists it: no empty frame between.
import { useEffect, useRef, useState } from 'react'
import type { Attachment } from '@superego/protocol'
import { Button } from '@superego/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { ComposerBox } from './composer-box.tsx'
import type { ThreadDraft } from './history.ts'
import { useLocalState } from './local-state.ts'
import { startThread } from './Home.tsx'
import { useRegistry } from './registry.tsx'
import { NoModel } from './Setup.tsx'
import { shortPath } from './short-path.ts'
import { useAllThreads, useDraft } from './state.tsx'

type Failure = { kind?: string; message: string }

/** How long a started thread may take to be listed before it's shown all the same (it's shown as soon as it is). */
const LISTED_WITHIN = 2000

/** A draft's own key: what's typed in it is kept under it. */
const draftKey = (draft: ThreadDraft) => `draft.new.${JSON.stringify([draft.machine, draft.cwd ?? '', draft.profile ?? '', draft.title ?? ''])}`

/** What a draft is called: its title, else what it is. */
export const draftTitle = (draft: ThreadDraft) => draft.title?.trim() || 'New thread'

/** The draft in the main area: what it is and where, and the composer whose first message starts it. */
export function ThreadDraftView({ machine, draft }: { machine: MachineEntry | undefined; draft: ThreadDraft }) {
  const dispatch = useRegistry().router.dispatch
  const { started } = useDraft()
  const [text, setText] = useLocalState(draftKey(draft), '', { shared: true })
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
  if (!machine || machine.state !== 'connected') {
    return <div className="app__empty">{machine ? `${machine.label} isn't connected.` : `${draft.machine} isn't one of this window's machines.`}</div>
  }
  const where = [draft.cwd && shortPath(draft.cwd), machine.id === 'local' ? undefined : `on ${machine.label}`].filter(Boolean).join(' ')
  const send = async ({ allow = false } = {}) => {
    // What the box holds now: a keypress straight after typing can come before the typing's render.
    const prompt = (input.current?.value ?? text).trim()
    if ((!prompt && !files.length) || busy) return
    setBusy(true)
    setError(undefined)
    try {
      if (allow && draft.profile) await dispatch('profile.allow', { ...(draft.cwd ? { cwd: draft.cwd } : {}), name: draft.profile }, { machine: machine.id, source: 'draft' })
      const created = await startThread(dispatch, machine.id, draft, { prompt, attachments: files }, 'draft')
      setText('')
      setMade(created.id)
    } catch (failure) {
      console.error(`Starting ${draftTitle(draft)} on ${machine.label} failed`, failure)
      setError(failure as Failure)
      setBusy(false)
    }
  }
  return (
    <div className="thread-draft">
      <header className="thread-draft__head">
        <h1 className="thread-draft__title">{draftTitle(draft)}</h1>
        {where && <p className="thread-draft__where superego-selectable">{where}</p>}
      </header>
      <ComposerBox className="thread-draft__composer new-thread__composer" where={{ machine, cwd: draft.cwd ?? '' }} text={text} setText={setText} files={files} setFiles={setFiles}
        inputRef={input} aria-label="Message" autoFocus placeholder={draft.profile ? `Message ${draft.profile}…` : 'What should it work on?'} disabled={busy}
        onError={(message) => setError({ message })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void send()
          }
        }} />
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
