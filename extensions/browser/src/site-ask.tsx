// The user's say on whether the agent may use a site's pages (daemon.ts asks, as the thread's question): a card on the
// composer (SiteAskCard), and the same question in a pane the agent opened at the site, where its page would load
// (SiteAskGate). Allow lets the agent use it in this thread, Always allow in every thread (Settings → Site permissions
// lists it), Don't allow keeps it from asking again here. Either place answers it, in a window or on a phone. And files
// the agent would put into a page on another site, asked each time on the composer: the files in full, Allow or Don't
// allow.
import { useState } from 'react'
import { Glyph, STATUS_WORDS, useDispatch, useValue, type MachineEntry } from '@superego/app/ui'
import type { ThreadInfo } from '@superego/protocol'
import { Button, GlobeIcon } from '@superego/ui'
import { about, ANSWER, ASK_DETAIL, askLine, askQuestion, ASKS, type SiteAnswer, type SiteAsk } from './shared.ts'

/** What the agent asks of `thread` about sites, oldest first (none where the daemon half isn't set up). */
export const useSiteAsks = (machine: MachineEntry, thread: string): SiteAsk[] => useValue<SiteAsk[]>(machine, ASKS, { scope: thread }) ?? []

/** Answer an ask; a failure is said where it was answered. */
function useAnswer(machine: MachineEntry, ask: SiteAsk) {
  const dispatch = useDispatch()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const answer = (value: SiteAnswer) => {
    setError(undefined)
    setBusy(true)
    dispatch(ANSWER, { id: ask.id, answer: value }, { machine: machine.id, source: about.name })
      .catch((e: Error) => { console.error(`Answering whether the agent may use ${ask.site}:`, e); setError(e.message) })
      .finally(() => setBusy(false))
  }
  return { answer, error, busy }
}

function Answers({ answer, busy, once }: { answer(value: SiteAnswer): void; busy: boolean; once?: boolean }) {
  return (
    <div className="browser-site-ask__answers">
      <Button variant="ghost" disabled={busy} onClick={() => answer('deny')}>Don't allow</Button>
      {!once && <Button disabled={busy} onClick={() => answer('always')}>Always allow</Button>}
      <Button variant="primary" disabled={busy} onClick={() => answer('allow')}>Allow</Button>
    </div>
  )
}

/** Above the composer: the oldest ask, while the agent waits on it. */
export function SiteAskCard({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const first = useSiteAsks(machine, thread.id)[0]
  if (!first) return null
  return <Card key={first.id} machine={machine} ask={first} />
}

function Card({ machine, ask }: { machine: MachineEntry; ask: SiteAsk }) {
  const { answer, error, busy } = useAnswer(machine, ask)
  return (
    <div className="browser-site-ask" role="group" aria-label={askLine(ask)}>
      <div className="browser-site-ask__label"><Glyph shape="question" />{STATUS_WORDS.question}</div>
      <div className="browser-site-ask__card dock__join">
        <span className="browser-site-ask__icon" aria-hidden><GlobeIcon size={14} /></span>
        <div className="browser-site-ask__text">
          <div className="browser-site-ask__question">{askLine(ask)}</div>
          {ask.files
            ? <ul className="browser-site-ask__files superego-selectable">{ask.files.map((file) => <li key={file}>{file}</li>)}</ul>
            : <div className="browser-site-ask__detail">{ASK_DETAIL}</div>}
          {ask.url && <div className="browser-site-ask__url superego-selectable" title={ask.url}>{ask.url}</div>}
        </div>
        <Answers answer={answer} busy={busy} once={Boolean(ask.files)} />
        {error && <div className="browser-site-ask__error superego-selectable" role="alert">{error}</div>}
      </div>
    </div>
  )
}

/** In a pane the agent opened at the site, in place of its page: the same question, answered here or on the composer. */
export function SiteAskGate({ machine, ask }: { machine: MachineEntry; ask: SiteAsk }) {
  const { answer, error, busy } = useAnswer(machine, ask)
  return (
    <>
      <p className="browser-agent-page__question">{askQuestion(ask.site)}</p>
      <p>{ASK_DETAIL}</p>
      <Answers answer={answer} busy={busy} />
      {error && <p className="browser-agent-page__error superego-selectable" role="alert">{error}</p>}
    </>
  )
}
