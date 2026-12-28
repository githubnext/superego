// Who has a Browser pane's page, and what the user can do about it, drawn in the window: a bar under the page (HandBar),
// and the pane's card over the composer while it's minimized (MinimizedPages). Both say what control.ts works out, and act
// alike (usePageControl). While the agent drives the page here, the pane has a frame and the app's own Take over and Stop
// over the page (ui.tsx) in the bar's place.
//
// Handing back only releases the page. Going on is the user's own word: a message in the thread, sent once the page is
// known to be the agent's again; or, where the agent waits for an answer, the user is taken to its question to answer it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  expandPane, hasWebViews, minimizePane, useDispatch, useImageSource, useKeptPage, useMinimizedPanes, useNarrow, type Icon, type KeptPage, type MachineEntry, type SlotProps,
} from '@superegotools/app/ui'
import { plainText, type Pane, type ThreadInfo } from '@superegotools/protocol'
import {
  ArrowsOutSimpleIcon, Button, CheckIcon, CursorIcon, GlobeIcon, HandIcon, IconButton, ShieldCheckIcon, StopIcon, UploadSimpleIcon,
} from '@superegotools/ui'
import { nextOf, stepLabel, type Next, type PageHere } from './control.ts'
import { about, ASK_DETAIL, askLine, BROWSER, mentionTitle, type BrowserParams, type StepImage } from './shared.ts'
import { asksFirst, webAddress } from './address.ts'
import { answersTo, useAnswerAsk } from './site-ask.tsx'
import { useBrowserControl } from './use-control.ts'

/** What telling the agent to go on says in the thread. */
export const GO_ON = 'Go on'

type Where = { machine: MachineEntry; thread: ThreadInfo; pane: Pane }
const refOf = ({ machine, thread, pane }: Where) => ({ machine: machine.id, thread: thread.id, pane: pane.id })

/** The address a pane waits at for the user to open it: a page of the agent's choosing beyond this computer (ui.tsx). */
export function gateOf(pane: Pane): string | undefined {
  const given = (pane.params as BrowserParams | undefined)?.url
  const url = given === undefined ? undefined : webAddress(given)
  return pane.by === 'agent' && url && asksFirst(url) ? url : undefined
}

/** Who has a pane's page as this window knows it, and what the user does about it; what of that failed, said (`error`). */
export function usePageControl(where: Where) {
  const { machine, thread, pane } = where
  const kept = useKeptPage(refOf(where))
  // Framed, the page is this window's own: nothing the agent has, or could be taken over.
  const here: PageHere | undefined = hasWebViews() ? { by: kept?.driving && kept.driving.by, ...(kept?.access ? { access: kept.access } : {}) } : undefined
  const { control, handBack } = useBrowserControl({ machine, thread, pane, page: here })
  const dispatch = useDispatch()
  const answer = useAnswerAsk(machine)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // The agent has it again: what failed before is over.
  useEffect(() => { if (control.mode === 'driving') setError(undefined) }, [control.mode])
  const status = useRef(thread.status)
  status.current = thread.status

  const on = { machine: machine.id, source: about.name }
  const act = (what: string, work: () => Promise<unknown>) => () => {
    setBusy(true)
    setError(undefined)
    work().catch((e: Error) => {
      console.error(`${what}:`, e)
      setError(e.message)
    }).finally(() => setBusy(false))
  }
  /** On with it: a message, unless a question waits (or came up meanwhile), which is the user's to answer. */
  const goOn = async (next: Next) => {
    if (next === 'message' && nextOf(status.current) === 'message') return dispatch('thread.send', { thread: thread.id, text: GO_ON }, on)
    await dispatch('pane.focus', { thread: thread.id }, on)
    // The one the composer answers (Other… picks it), where it answers one.
    ;(document.querySelector('.thread [data-answering]') ?? document.querySelector('.thread [data-ask]'))?.scrollIntoView({ block: 'nearest' })
    return dispatch('focus.prompt')
  }
  return {
    control, kept, busy, error,
    /** The agent drives it in this window: framed, with the app's controls over it. */
    framed: control.mode === 'driving' && kept?.driving?.by === 'agent' && !kept.elsewhere,
    /** The user takes it: at once, or, not in this window yet (the agent opened it out of sight), as its pane draws it. */
    take() { if (kept) kept.drive('take'); else taking = pane.id },
    stop: () => dispatch('thread.stop', { thread: thread.id }, on),
    act,
    goOn: act('Telling the agent to go on', () => goOn(control.next)),
    handBack: act('Handing the page back', handBack),
    resume: act('Handing the page back to go on', async () => goOn((await handBack()).next)),
    open: act('Opening the page', () => dispatch('pane.update', { thread: thread.id, pane: pane.id, params: pane.params }, on)),
    answers: control.ask && answersTo(control.ask).map(({ label, answer: value }) => ({ label, answer: value, run: act(`Answering "${askLine(control.ask!)}"`, () => answer(control.ask!, value)) })),
  }
}
export type PageControl = ReturnType<typeof usePageControl>

/** The pane whose page is to be taken over as this window has it. */
let taking: string | undefined

/** In the pane: Take over, asked for before its page was in this window, done as it is; given up as the pane goes. */
export function useTaking(pane: string, kept: KeptPage | undefined) {
  useEffect(() => {
    if (!kept || taking !== pane) return
    taking = undefined
    kept.drive('take')
  })
  useEffect(() => () => { if (taking === pane) taking = undefined }, [pane])
}

type Act = { label: string; variant?: 'primary' | 'ghost'; run(): void }
type Words = { tone: 'agent' | 'waits' | 'you' | 'quiet'; icon: Icon; fill?: boolean; title: string; line?: string | undefined; acts: Act[] }

/** What's said of the page and offered, by who has it (control.ts's modes). `take`: taking it over, as where it's drawn does. */
function wordsOf({ page, gate, status, take }: { page: PageControl; gate: string | undefined; status: ThreadInfo['status']; take(): void }): Words {
  const { control } = page
  const { mode, site, here } = control
  const at = control.host ? `on ${control.host}` : 'somewhere else'
  const takeOver: Act[] = here ? [{ label: 'Take over', run: take }] : []
  const stop: Act = { label: 'Stop', variant: 'ghost', run: page.act('Stopping the agent', page.stop) }
  const resume: Act = { label: 'Hand back and continue', run: page.resume }
  const goOn: Act = { label: 'Tell it to go on', run: page.goOn }
  switch (mode) {
    case 'site':
    case 'upload': return {
      tone: 'waits', icon: mode === 'site' ? ShieldCheckIcon : UploadSimpleIcon, title: askLine(control.ask!),
      line: control.ask!.files?.join('\n') ?? ASK_DETAIL,
      acts: (['allow', 'always', 'deny'] as const).flatMap((value) => page.answers!.filter((a) => a.answer === value))
        .map(({ label, answer, run }) => ({ label, run, ...(answer === 'allow' ? { variant: 'primary' as const } : answer === 'deny' ? { variant: 'ghost' as const } : {}) })),
    }
    case 'driving': return {
      tone: here ? 'agent' : 'quiet', icon: CursorIcon, fill: true, title: here ? 'Agent is driving' : `The agent is using this page ${at}`,
      line: here ? control.step && stepLabel(control.step) : 'The page here is a separate one.', acts: [...takeOver, stop],
    }
    case 'waiting': return { tone: 'waits', icon: HandIcon, title: 'The agent is waiting for you', line: status.msg && plainText(status.msg), acts: [...takeOver, stop] }
    case 'taken': return {
      tone: 'you', icon: HandIcon, fill: true, title: here ? 'You’re driving' : `You have the page ${at}`, line: 'The agent can’t use this page until you hand it back.',
      // At work on something else, it goes on by itself.
      acts: [...(status.state === 'working' ? [] : [resume]), { label: 'Hand back', ...(status.state === 'working' ? {} : { variant: 'ghost' as const }), run: page.handBack }],
    }
    case 'blocked': return {
      tone: 'waits', icon: HandIcon, fill: true, title: 'The agent is waiting for this page', line: `You still have it${here ? '' : ` ${at}`}, so the agent can’t continue.`,
      acts: [resume, { label: 'Hand back', variant: 'ghost', run: page.handBack }],
    }
    case 'handedBack': return { tone: 'waits', icon: CheckIcon, title: 'You handed the page back', line: `The agent goes on when you ${control.next === 'question' ? 'answer it' : 'tell it to'}.`, acts: [goOn] }
    case 'stopped': return {
      tone: 'quiet', icon: StopIcon, fill: true, title: 'You stopped the agent', acts: [goOn],
      line: control.access === 'allowed' ? `It can use ${site} again when you tell it to go on.` : undefined,
    }
    case 'refused': return { tone: 'quiet', icon: GlobeIcon, title: `The agent can’t use ${site}`, line: 'You didn’t allow it in this thread.', acts: gate ? [{ label: 'Open page', run: page.open }] : [] }
    case 'idle': return control.unknown
      // Neither theirs nor free, until the app there says: handing it back would fail.
      ? { tone: 'quiet', icon: HandIcon, title: `You may still have this page ${at}`, line: 'Superego isn’t connected there.', acts: [] }
      : gate
      ? { tone: 'quiet', icon: GlobeIcon, title: `The agent opened a page on ${URL.parse(gate)?.host ?? gate}`, acts: [{ label: 'Open page', variant: 'primary', run: page.open }] }
      : { tone: 'quiet', icon: GlobeIcon, title: 'No one is driving', line: status.state === 'done' ? 'The agent is finished.' : undefined, acts: [] }
  }
}

/** The words, as both draw them: what failed in the line's place. */
const Said = ({ words, error, icon }: { words: Words; error: string | undefined; icon: boolean }) => (
  <div className="browser-hand__words" role="status">
    <b>{icon && <WordsIcon words={words} size={14} />}{words.title}</b>
    {error ? <span className="browser-hand__error superego-selectable" role="alert">{error}</span> : words.line && <span className="browser-hand__line">{words.line}</span>}
  </div>
)
const WordsIcon = ({ words: { icon: Glyph, fill }, size }: { words: Words; size: number }) => <Glyph size={size} weight={fill ? 'fill' : 'regular'} aria-hidden />

/**
 * What can be done. As it changes under the keyboard, the keyboard goes to what's first now. A key held down, or the
 * second click of a double one, doesn't press what came in the place of what it pressed.
 */
function Acts({ acts, busy }: { acts: Act[]; busy: boolean }) {
  const row = useRef<HTMLDivElement>(null)
  const held = useRef(false)
  const labels = acts.map((a) => a.label).join('\n')
  useEffect(() => {
    if (held.current && !busy && (!document.activeElement || document.activeElement === document.body)) row.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [labels, busy])
  if (!acts.length) return null
  return (
    <div ref={row} className="browser-hand__acts" onFocus={() => { held.current = true }} onBlur={(event) => { if (event.relatedTarget) held.current = false }}
      onKeyDown={(event) => { if (event.repeat && event.key === 'Enter') event.preventDefault() }}>
      {acts.map(({ label, variant, run }) => <Button key={label} {...(variant ? { variant } : {})} disabled={busy} onClick={(event) => { if (event.detail < 2) run() }}>{label}</Button>)}
    </div>
  )
}

/** Under the page in its pane: none while it's framed (the app's controls are over it), and where nothing's to say. */
export function HandBar({ page, gate, status, take, leave }: {
  page: PageControl; gate: string | undefined; status: ThreadInfo['status']; take(): void
  /** The bar goes, with the keyboard in it: to the page's box. */
  leave(): void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const narrow = useNarrow()
  const left = useRef(leave)
  left.current = leave
  useLayoutEffect(() => {
    const el = bar.current
    return () => { if (el?.contains(document.activeElement)) left.current() }
  }, [])
  const words = wordsOf({ page, gate, status, take })
  return (
    <div ref={bar} className={`browser-hand is-${words.tone} ${narrow ? 'is-narrow' : ''}`} role="group" aria-label={words.title}>
      <WordsIcon words={words} size={18} />
      <Said words={words} error={page.error} icon={false} />
      <Acts acts={words.acts} busy={page.busy} />
    </div>
  )
}

// ── Minimized ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The pane minimized just now, by its button: its card takes the keyboard as it's drawn. One drawn anew later doesn't. */
let minimizing: string | undefined

export function minimize(where: Where) {
  minimizing = where.pane.id
  minimizePane(refOf(where))
}

/** A thread's Browser panes minimized in this window, over its composer: who has each page, and the way back to it. */
export function MinimizedPages({ machine, thread }: SlotProps['composer.above']) {
  const ids = useMinimizedPanes(machine.id, thread.id)
  const panes = ids.flatMap((id) => thread.panes?.find((p) => p.id === id && p.kind === BROWSER) ?? [])
  if (!panes.length) return null
  return <div className="browser-minis">{panes.map((pane) => <Card key={pane.id} machine={machine} thread={thread} pane={pane} />)}</div>
}

function Card(where: Where) {
  const { machine, thread, pane } = where
  const page = usePageControl(where)
  const narrow = useNarrow()
  const gate = gateOf(pane)
  const { mode, preview, next } = page.control
  const expand = () => expandPane(refOf(where))
  const words = wordsOf({ page, gate, status: thread.status, take: () => { page.take(); expand() } })
  const button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (minimizing !== pane.id) return
    minimizing = undefined
    button.current?.focus({ preventScroll: true })
  }, [])
  const expander = <IconButton ref={button} className="browser-mini__expand" label="Expand the browser" variant="ghost" onClick={expand}><ArrowsOutSimpleIcon size={14} aria-hidden /></IconButton>
  const asks = mode === 'site' || mode === 'upload'
  if (gate || asks || mode === 'idle' || mode === 'refused') {
    return (
      <div className={`browser-mini is-slim ${narrow ? 'is-narrow' : ''}`} role="group" aria-label="Browser">
        <GlobeIcon size={14} aria-hidden />
        <span className="browser-mini__name" role="status">{nameOf(pane, page.kept)} · {gate ? 'Not opened yet' : asks ? 'Waiting for your answer' : words.title}</span>
        {expander}
      </div>
    )
  }
  // The thread says how to stop the agent, and has its question, right beside this: only what's about the page is here.
  const acts = words.acts.filter(({ label }) => label !== 'Stop' && !(mode === 'handedBack' && next === 'question'))
  return (
    <div className={`browser-mini is-${words.tone} ${narrow ? 'is-narrow' : ''} ${acts.length ? 'has-acts' : ''}`} role="group" aria-label="Browser">
      <Picture machine={machine} thread={thread.id} image={preview} onOpen={expand} />
      <Said words={words} error={page.error} icon />
      {expander}
      <Acts acts={acts} busy={page.busy} />
    </div>
  )
}

/** The page after the agent's last step, while it has it; else, and until that's read, that it's a page. */
function Picture({ machine, thread, image, onOpen }: { machine: MachineEntry; thread: string; image: StepImage | undefined; onOpen(): void }) {
  const { src } = useImageSource(machine, thread, image && { name: 'The page after the agent’s last step', ...image }, Boolean(image))
  return (
    <button type="button" className="browser-mini__shot" tabIndex={-1} aria-hidden onClick={onOpen}>
      {image && src ? <img src={src} alt="" draggable={false} /> : <GlobeIcon size={24} />}
    </button>
  )
}

/** A page by its host (where it is now), or its file's name. */
const nameOf = (pane: Pane, kept: KeptPage | undefined) =>
  (kept?.state && /^https?:/.test(kept.state.url) && URL.parse(kept.state.url)?.host) || mentionTitle((pane.params ?? {}) as BrowserParams)
