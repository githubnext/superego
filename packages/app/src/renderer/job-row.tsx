// At a transcript's end, what this computer's daemon says of its thread besides the thread itself (protocol's away.ts):
// the messages held for it, as the bubbles they'll be; then the job there is for it (a start, an archive, a deletion):
// at work, with the step it's at, for how long and what it prints; asking, its choices to pick from; failed, with what
// to do about it; or its machine on its way up, or not; and how it ended, when its machine went with it.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { placeKey, type HeldMessage, type Job, type JobChoice, type Result, type ThreadEnded, type ThreadInfo } from '@superegotools/protocol'
import { Button, CheckIcon, FileIcon, Glyph } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { useAskedHere } from './asked-here.ts'
import { useHeldMessages, useJob, useMachineJob, useWake } from './away.tsx'
import { call } from './client.ts'
import { errorWords } from './each-thread.ts'
import { choiceDigit } from './keys.ts'
import { Retry, startCase } from './MachineAuthNotice.tsx'
import { nounOf } from './machine-state.ts'
import { Markdown } from './Markdown.tsx'
import { ModelPicker } from './model-picker.tsx'
import { takeOnFrom } from './thread-actions.tsx'
import { takeBackInto, TooLarge } from './taking.ts'
import { threadTarget } from './sidebar/drop.ts'
import { sayFailure } from './sidebar/state.ts'
import { useAllProjects } from './state.tsx'
import { useRegistry } from './registry.tsx'
import { QuestionView } from './waiting.tsx'

// ── Answering a job ───────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Pick one of a job's choices. `answering`, the one on its way: from then until the job says something else. Answered
 * in another window first (`stale`), nothing's said: what it is now comes by itself.
 */
export function useJobAnswer(job: Job) {
  const dispatch = useRegistry().router.dispatch
  const [at, setAt] = useState<{ token: string; choice?: string; failure?: string }>()
  const now = at?.token === job.token ? at : undefined
  const answer = useCallback(async (choice: JobChoice, value?: string) => {
    setAt({ token: job.token, choice: choice.id })
    try {
      await dispatch('job.answer', { job: job.id, token: job.token, choice: choice.id, ...(value !== undefined ? { value } : {}) }, { machine: 'local', source: 'job' })
    } catch (error) {
      if ((error as { kind?: string } | undefined)?.kind === 'stale') return
      console.error(`Answering "${job.title}" with ${choice.label} failed`, error)
      setAt({ token: job.token, failure: errorWords(error) })
      throw error
    }
  }, [dispatch, job.id, job.token])
  /** The same from a button beside where `failure` is said. */
  const pick = useCallback((choice: JobChoice, value?: string) => {
    answer(choice, value).catch(() => { /* logged, and said there */ })
  }, [answer])
  return { answer, pick, answering: now?.choice, failure: now?.failure }
}

/** Whether a job's question is asked over the window: said to be, and one a dialog holds (Cancel, one that destroys, one that does it). */
export function dialogOf(job: Job): { confirm: JobChoice; alternative?: JobChoice; cancel?: JobChoice } | undefined {
  if (job.state !== 'asking' || !job.dialog || !job.choices?.length) return undefined
  const cancel = job.choices.find((c) => c.cancel)
  const rest = job.choices.filter((c) => !c.cancel)
  const confirm = rest.find((c) => c.style === 'primary') ?? rest.at(-1)
  const others = rest.filter((c) => c !== confirm)
  if (!confirm || others.length > 1 || job.choices.some((c) => c.pick)) return undefined
  return { confirm, ...(others[0] ? { alternative: others[0] } : {}), ...(cancel ? { cancel } : {}) }
}

/** What a job's about: the detail, and the files. */
export const JobAbout = ({ job, detail = true }: { job: Job; detail?: boolean }) => (
  <>
    {detail && job.detail && <p className="job-row__detail">{job.detail}</p>}
    {job.items && job.items.length > 0 && <ul className="job-row__items superego-selectable">{job.items.map((item) => <li key={item}>{item}</li>)}</ul>}
  </>
)

// ── The rows ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** A line at the transcript's end, as a reported task is drawn: its mark, what, and under that how or why. */
function Row({ mark, title, tone, children }: { mark: ReactNode; title: string; tone?: 'failed'; children?: ReactNode }) {
  return (
    <div className={`job-row ${tone === 'failed' ? 'job-row--failed' : ''}`} role={tone === 'failed' ? 'alert' : 'status'}>
      <span className="job-row__mark">{mark}</span>
      <div className="job-row__body">
        <div className="job-row__title superego-selectable">{title}</div>
        {children}
      </div>
    </div>
  )
}

/** How long since `from`: "1:12", "1:02:03"; nothing for the first few seconds. */
export function elapsed(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 5) return ''
  const two = (n: number) => String(n).padStart(2, '0')
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  return <>{elapsed(now - since)}</>
}

/** A thread's job, at its transcript's end; `keys`, its question answered by ⌃1–⌃9 (not in a pane, where they're the thread's own). */
export function JobRow({ machine, thread, keys }: { machine: MachineEntry; thread: ThreadInfo; keys: boolean }) {
  const job = useJob(machine.id, thread.id)
  return job ? <JobView at={placeKey({ machine: machine.id, thread: thread.id })} job={job} keys={keys} /> : null
}

/** A job as it is now, wherever it's said: its thread's end, or its machine's row (a kept one's deletion). */
export function JobView({ at, job, keys, inline = false }: { /** Its place, by which it's asked over the window that asked for it. */ at: string; job: Job; keys: boolean; /** What may be done while it runs is said with it: where there's no thread's menu for it. */ inline?: boolean }) {
  const here = useAskedHere().includes(at)
  // Asked over this window (away-asks.tsx): not twice. In any other, here.
  if (here && dialogOf(job)) return null
  if (job.state === 'asking') return <JobAsk key={job.token} job={job} keys={keys} />
  return job.state === 'failed' ? <JobFailed key={job.token} job={job} /> : <JobRunning job={job} inline={inline} />
}

/**
 * (API ^5.96) How a machine an extension made is being put away, wherever its machines are listed: archived with the
 * thread it belongs to, or, a kept one, deleted; at work, asking or failed, with what may be done. Nothing when it isn't.
 */
export function MachineJob({ machine }: { machine: Pick<MachineEntry, 'id'> }) {
  const found = useMachineJob(machine.id)
  return found ? <JobView at={found.key} job={found.job} keys={false} inline /> : null
}

function JobRunning({ job, inline }: { job: Job; inline: boolean }) {
  const [log, setLog] = useState(false)
  const { pick, answering, failure } = useJobAnswer(job)
  return (
    <Row mark={<Glyph shape="working" quiet />} title={job.title}>
      <div className="job-row__line">
        {job.detail && <span className="job-row__step superego-selectable">{job.detail}</span>}
        <span className="job-row__elapsed"><Elapsed since={job.since} /></span>
        {job.log && <button type="button" className="job-row__log-button" aria-expanded={log} onClick={() => setLog(!log)}>{log ? 'Hide log' : 'Show log'}</button>}
      </div>
      {log && <JobLog job={job} />}
      {inline && job.choices && job.choices.length > 0 && (
        <div className="job-row__actions">{job.choices.map((choice) => <Button key={choice.id} disabled={answering !== undefined} onClick={() => pick(choice)}>{choice.label}</Button>)}</div>
      )}
      {failure && <div className="job-row__problem superego-selectable" role="alert">{failure}</div>}
    </Row>
  )
}

function JobFailed({ job }: { job: Job }) {
  const { pick, answering, failure } = useJobAnswer(job)
  const [log, setLog] = useState(false)
  const choices = job.choices ?? []
  return (
    <Row mark={<Glyph shape="error" />} title={job.title} tone="failed">
      {(job.detail || job.log) && (
        <div className="job-row__line">
          {job.detail && <span className="job-row__step superego-selectable">{job.detail}</span>}
          {job.log && <button type="button" className="job-row__log-button" aria-expanded={log} onClick={() => setLog(!log)}>{log ? 'Hide log' : 'Show log'}</button>}
        </div>
      )}
      <JobAbout job={job} detail={false} />
      {log && <JobLog job={job} />}
      {choices.length > 0 && (
        <div className="job-row__actions">
          {choices.map((choice) => (
            <Button key={choice.id} variant={choice.style === 'primary' ? 'primary' : 'default'} className={choice.style === 'danger' ? 'job-row__danger' : ''} title={choice.detail}
              disabled={answering !== undefined} onClick={() => pick(choice)}>{choice.label}</Button>
          ))}
        </div>
      )}
      {failure && <div className="job-row__problem superego-selectable" role="alert">{failure}</div>}
    </Row>
  )
}

/** A job's question, drawn as an agent's is; the composer keeps what's typed for the thread, ⌃1–⌃9 pick. */
function JobAsk({ job, keys }: { job: Job; keys: boolean }) {
  const { pick: answer, answering, failure } = useJobAnswer(job)
  // The one that picks a model, pressed: its menu, over all of the machine's.
  const [picking, setPicking] = useState<JobChoice>()
  const card = useRef<HTMLElement>(null)
  // What it's meant to be answered with first, what destroys something last: never under ⌃1.
  const rank = (c: JobChoice) => c.style === 'primary' ? 0 : c.style === 'danger' ? 2 : 1
  const options = (job.choices ?? []).filter((c) => !c.cancel).sort((a, b) => rank(a) - rank(b))
  // A start's Cancel is in its thread's menu, not among the answers.
  const cancel = job.what === 'start' ? undefined : job.choices?.find((c) => c.cancel)
  const pick = (index: number) => {
    const choice = options[index]
    if (!choice || answering !== undefined) return
    if (choice.pick === 'model') return setPicking(choice)
    answer(choice)
  }
  const latest = useRef(pick)
  latest.current = pick
  useEffect(() => {
    if (!keys) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      const digit = choiceDigit(event)
      if (digit === undefined || digit > options.length || event.defaultPrevented || event.repeat) return
      const view = card.current?.closest('.panes') ?? card.current?.closest('.thread')
      if (event.target !== document.body && !(event.target instanceof Node && view?.contains(event.target))) return
      event.preventDefault()
      latest.current(digit - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [keys, options.length])
  return (
    <section ref={card} className="ask job-ask" role="group" aria-label={job.title}>
      <QuestionView question={<span className="superego-selectable">{job.title}</span>} {...(job.detail || job.items?.length ? { detail: <JobAbout job={job} /> } : {})}
        options={options.map((c) => ({ label: c.label, ...(c.detail ? { description: c.detail } : {}) }))} keys={keys} busy={answering !== undefined} pick={pick} />
      {picking && <PickModel job={job} onPick={(model) => answer(picking, model)} />}
      {cancel && <div className="ask-actions"><Button disabled={answering !== undefined} onClick={() => answer(cancel)}>{cancel.label}</Button></div>}
      {failure && <div className="ask__error superego-selectable" role="alert">{failure}</div>}
    </section>
  )
}

/** The model menu over a job's models, open as it's drawn. */
function PickModel({ job, onPick }: { job: Job; onPick(model: string): void }) {
  const at = useRef<HTMLSpanElement>(null)
  useEffect(() => { at.current?.querySelector('button')?.click() }, [])
  return (
    <span ref={at} className="job-ask__models">
      <ModelPicker label="Model" catalog={job.models} value={null} placeholder={job.models ? 'Pick a model' : 'No models'} onChange={(model) => { if (model) onPick(model) }} />
    </span>
  )
}

/** How often a job's output is asked for again while it's shown (ms). */
const LOG_EVERY = 1000
/** Colours and cursor moves, as a script on a terminal prints them: this isn't one. */
// eslint-disable-next-line no-control-regex
const CONTROLS = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])|\r(?=\n)/g

/** What a job prints, as it does: followed at its end unless scrolled up from it. */
function JobLog({ job }: { job: Job }) {
  const [text, setText] = useState<string>()
  const [failure, setFailure] = useState<string>()
  const next = useRef(0)
  const box = useRef<HTMLPreElement>(null)
  const atEnd = useRef(true)
  const running = job.state === 'running'
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const got = await call<Result<'job.log'>>('local', 'job.log', { job: job.id, from: next.current })
        if (!alive) return
        next.current = got.next
        setText((was) => (was ?? '') + got.text)
        setFailure(undefined)
      } catch (error) {
        console.error(`Reading what "${job.title}" printed failed`, error)
        if (alive) setFailure(errorWords(error))
      }
      if (alive && running) timer = setTimeout(() => void read(), LOG_EVERY)
    }
    void read()
    return () => { alive = false; clearTimeout(timer) }
  }, [job.id, running])
  useEffect(() => { const el = box.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight }, [text])
  return (
    <>
      <pre ref={box} className="job-row__log superego-selectable" tabIndex={0} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
        {text === undefined ? failure ? '' : 'Loading…' : text.replace(CONTROLS, '').trimEnd() || 'Nothing yet'}
      </pre>
      {failure && <div className="job-row__problem superego-selectable" role="alert">Couldn’t read it: {failure}</div>}
    </>
  )
}

// ── Its machine ───────────────────────────────────────────────────────────────────────────────────────────────────
/** A thread's machine on its way up for it, or one that couldn't be woken, or stopped; and a copy that may miss the newest. */
export function MachineRow({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const job = useJob(machine.id, thread.id)
  const { wake, failure } = useWake(machine)
  const name = nounOf(machine)
  const problem = machine.sleep?.problem ?? failure
  if (job || machine.state === 'connected') return null
  return (
    <>
      {thread.copy?.behind && <p className="job-row__behind superego-selectable">The newest messages may be missing: {thread.copy.behind}</p>}
      {machine.copied && (
        <Row mark={<Glyph shape="error" quiet />} title={`${startCase(name)} is offline`}>
          {thread.copy && <div className="job-row__line"><span className="job-row__step superego-selectable" title={machine.error}>As of {new Date(thread.copy.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span></div>}
          <div className="job-row__actions"><Retry machine={machine} /></div>
        </Row>
      )}
      {machine.state === 'waking' && <Row mark={<Glyph shape="working" quiet />} title={`Waking ${name}`} />}
      {machine.state === 'asleep' && problem && (machine.sleep?.pausing
        // Not known to have stopped: tried again by itself.
        ? <Row mark={<Glyph shape="error" />} title={`Couldn’t put ${name} to sleep`} tone="failed"><div className="job-row__line"><span className="job-row__step superego-selectable">{problem}</span></div></Row>
        : (
          <Row mark={<Glyph shape="error" />} title={`Couldn’t wake ${name}`} tone="failed">
            <div className="job-row__line"><span className="job-row__step superego-selectable">{problem}</span></div>
            <div className="job-row__actions"><Button variant="primary" onClick={wake}>Try again</Button></div>
          </Row>
        ))}
    </>
  )
}

/** The last there is of a thread whose machine went with it: what became of its work. */
export const EndedRow = ({ ended }: { ended: ThreadEnded }) => (
  <Row mark={<CheckIcon size={13} weight="bold" aria-hidden />} title={ended.title}>
    {ended.detail && <div className="job-row__line"><span className="job-row__step superego-selectable">{ended.detail}</span></div>}
  </Row>
)

// ── Messages held for it ──────────────────────────────────────────────────────────────────────────────────────────
/**
 * What was written to a thread that can't take it yet, as the bubbles they'll be: on its way, refused (and why, those
 * after it waiting), or waiting, to be taken back to the composer; a start's first message goes with the start.
 */
export function HeldMessages({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const held = useHeldMessages(machine.id, thread.id)
  const refused = held.findIndex((message) => message.failed)
  return <>{held.map((message, i) => <HeldBubble key={message.id} machine={machine} thread={thread} message={message} behind={refused >= 0 && i > refused} />)}</>
}

/** `behind`: one before it was refused, so nothing sends it until that's taken back: drawn faint, and said. */
function HeldBubble({ machine, thread, message, behind }: { machine: MachineEntry; thread: ThreadInfo; message: HeldMessage; behind: boolean }) {
  const dispatch = useRegistry().router.dispatch
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const folder = useAllProjects().local?.find((p) => p.id === thread.project.id)?.paths[0]
  const takeBack = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      // Its thread kept here alone, there's no composer to take it back to: it goes in a draft that goes on from it.
      const at = { machine: machine.id, thread: thread.id }
      const back = thread.copy?.ended ? await takeOnFrom(dispatch, thread, message.id, folder)
        : await takeBackInto(at, message.id, { words: `draft.${machine.id}.${thread.id}`, files: threadTarget(machine.id, thread.id), thread: at }, dispatch)
      if (back !== undefined && !back?.returned) setProblem(back?.status === 'placed' ? 'It went in already.' : 'It isn’t waiting any more.')
    } catch (error) {
      if (error instanceof TooLarge) sayFailure('Threads', 'Took it back', error)
      else {
        console.error('Taking a held message back failed', error)
        setProblem(errorWords(error))
      }
    }
    setBusy(false)
  }
  const said = message.failed ? `Not sent: ${message.failed}` : message.sending ? 'On its way' : behind ? 'Waiting' : undefined
  return (
    <Bubble id={message.id} state={message.failed ? 'failed' : message.sending ? 'sending' : behind ? 'behind' : 'waiting'} text={message.text} files={message.attachments ?? []}>
      {(said || !message.prompt || problem) && <>
        {said && <span className={message.failed ? 'held-message__failed superego-selectable' : ''}>{said}</span>}
        {!message.prompt && !message.sending && <button type="button" className="job-row__log-button held-message__back" disabled={busy} onClick={() => void takeBack()}>Take back</button>}
        {problem && <span className="held-message__failed superego-selectable" role="alert">{problem}</span>}
      </>}
    </Bubble>
  )
}

/** A message that isn't in the thread, as the bubble it'll be; under it, what of it and what may be done. */
export function Bubble({ id, state, text, files, children }: { id: string; state: 'failed' | 'sending' | 'behind' | 'waiting'; text: string; files: readonly { name: string }[]; children: ReactNode }) {
  return (
    <div className="held-message" data-held={id} data-state={state}>
      <div className="msg msg--user">
        {text && <Markdown text={text} breaks />}
        {files.length > 0 && (
          <div className="msg__files">
            {files.map((file, i) => <span key={`${file.name}-${i}`} className="attachment"><span className="attachment__icon"><FileIcon size={14} aria-hidden /></span><span className="attachment__name">{file.name}</span></span>)}
          </div>
        )}
      </div>
      {children && <div className="held-message__foot">{children}</div>}
    </div>
  )
}
