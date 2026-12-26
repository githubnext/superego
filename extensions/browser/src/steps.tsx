// What the user sees of the agent using a Browser pane's page, beside the page itself (its pointer, overlay.ts): the
// bar over the page while it does (DrivingBar), and its steps in the transcript. Each step is a row like every other
// tool's (`Clicked button "Continue"`, with a crop of the element as it was; `Read the page · 58 elements`, opening to
// what it read; a screenshot shown inline), kept out of the run's fold; a run of more than three becomes a filmstrip of
// the page after each step (Filmstrip), its rows a click away.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ImageFrame, Lightbox, Output, ToolSteps, useImageSource, type Driving, type ImageItem, type MachineEntry, type ToolCallProps, type ToolGroupProps, type ToolRow, type ToolRowCall, type UiApi } from '@superegotools/app/ui'
import {
  ArrowsDownUpIcon, Button, CameraIcon, CaretRightIcon, ChatTextIcon, ClockIcon, CodeIcon, CursorClickIcon, CursorIcon, GlobeIcon, HandIcon,
  KeyboardIcon, ListBulletsIcon, ListChecksIcon, PulseIcon, StopIcon, TerminalIcon, UploadSimpleIcon, XIcon,
} from '@superegotools/ui'
import { TOOLS, type StepDetails, type StepImage } from './shared.ts'

/** How many steps a run shows as rows before they become a filmstrip. */
export const STRIP_AFTER = 3

/** Over the page while the agent uses it (or the user took it over): who has it, and what they can do. */
export function DrivingBar({ driving, onTake, onHandBack, onStop }: { driving: Driving; onTake(): void; onHandBack(): void; onStop(): void }) {
  const agent = driving.by === 'agent'
  return (
    <div className={`browser-driving ${agent ? 'is-agent' : 'is-user'}`} role="status">
      <span className="browser-driving__dot" aria-hidden />
      <span className="browser-driving__text">{agent ? 'Agent is using this page' : 'You have the page'}</span>
      {agent
        ? <>
            <Button className="browser-driving__take" onClick={onTake}><HandIcon size={13} aria-hidden />Take over</Button>
            <Button variant="ghost" className="browser-driving__stop" onClick={onStop}><StopIcon size={12} weight="fill" aria-hidden />Stop</Button>
          </>
        : <Button onClick={onHandBack}>Hand back</Button>}
    </div>
  )
}

const detailsOf = (call: { result?: { details?: unknown }; live?: { details?: unknown } }) => (call.result?.details ?? call.live?.details) as StepDetails | undefined
const arg = (call: ToolRowCall, key: string) => call.call.arguments[key]
const asItem = (image: StepImage, name: string): ImageItem => ({ name, path: image.path, mimeType: image.mimeType, ...(image.width && image.height ? { width: image.width, height: image.height } : {}) })
/** The element a step acted on, by its name: `button "Continue"` → `Continue`. */
const nameOf = (target: string | undefined) => target ? /"(.*)"/.exec(target)?.[1] ?? target : undefined

/** A crop of the element acted on, small, at the row's end. */
function Crop({ machine, thread, image, label }: { machine: MachineEntry; thread: string; image: StepImage; label: string }) {
  const { src } = useImageSource(machine, thread, asItem(image, label), true)
  return src ? <img className="browser-crop" src={src} alt={label} /> : null
}

/** Where a step was: the page's address, short. */
const where = (details: StepDetails | undefined) => {
  const parsed = details && URL.parse(details.url)
  return parsed ? (/^https?:$/.test(parsed.protocol) ? parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname) : details!.url) : undefined
}

/** Each tool's row, described: its verbs, what it acted on, and a little more. */
function rows(): Record<string, ToolRow> {
  const crop = (c: ToolRowCall): ReactNode => {
    const details = detailsOf(c)
    return details?.crop ? <Crop machine={c.machine} thread={c.thread.id} image={details.crop} label={details.target ?? ''} /> : undefined
  }
  return {
    [TOOLS.snapshot]: {
      icon: ListBulletsIcon, verbs: ['Read the page', 'Reading the page', "Couldn't read the page"], subject: () => null, weight: 1,
      meta: (c) => { const count = detailsOf(c)?.count; return count !== undefined ? `${count} elements` : undefined },
      body: (c) => c.result && !c.result.isError ? <Output text={c.result.text} className="superego-selectable" /> : undefined,
      phrase: (n) => n === 1 ? 'read the page' : `read the page ${n} times`,
    },
    [TOOLS.click]: {
      icon: CursorClickIcon, verbs: ['Clicked', 'Clicking', 'Click failed'], weight: 2,
      subject: (c) => nameOf(detailsOf(c)?.target) ?? String(arg(c, 'ref') ?? ''), meta: crop,
      phrase: (n) => n === 1 ? 'clicked once' : `clicked ${n} times`,
    },
    [TOOLS.type]: {
      icon: KeyboardIcon, verbs: ['Typed', 'Typing', 'Typing failed'], weight: 2,
      subject: (c) => {
        const into = nameOf(detailsOf(c)?.target)
        return <span className="row__arg">{JSON.stringify(String(arg(c, 'text') ?? ''))}{into ? <span className="browser-row__into"> into {into}</span> : null}</span>
      },
      meta: crop,
      phrase: (n) => n === 1 ? 'typed in a field' : `typed in ${n} fields`,
    },
    [TOOLS.press]: {
      icon: KeyboardIcon, verbs: ['Pressed', 'Pressing', 'Key press failed'], weight: 2,
      subject: (c) => String(arg(c, 'key') ?? ''),
      phrase: (n) => n === 1 ? 'pressed a key' : `pressed ${n} keys`,
    },
    [TOOLS.navigate]: {
      icon: GlobeIcon, weight: 1,
      verb: (c) => {
        const [done, working, failed] = arg(c, 'back') ? ['Went back', 'Going back', "Couldn't go back"] : arg(c, 'forward') ? ['Went forward', 'Going forward', "Couldn't go forward"]
          : arg(c, 'reload') ? ['Reloaded', 'Reloading', "Couldn't reload"] : ['Opened', 'Opening', "Couldn't open"]
        return c.state === 'error' ? failed : c.state === 'working' ? working : done
      },
      subject: (c) => typeof arg(c, 'url') === 'string' ? String(arg(c, 'url')) : where(detailsOf(c)) ?? null,
      phrase: (n) => n === 1 ? 'went to a page' : `went to ${n} pages`,
    },
    [TOOLS.select]: {
      icon: ListChecksIcon, verbs: ['Chose', 'Choosing', "Couldn't choose"], weight: 2,
      subject: (c) => {
        const values = arg(c, 'values')
        const into = nameOf(detailsOf(c)?.target)
        return <span className="row__arg">{Array.isArray(values) ? values.map((v) => JSON.stringify(String(v))).join(', ') : ''}{into ? <span className="browser-row__into"> in {into}</span> : null}</span>
      },
      meta: crop,
      phrase: (n) => n === 1 ? 'chose in a list' : `chose in ${n} lists`,
    },
    [TOOLS.hover]: {
      icon: CursorIcon, verbs: ['Hovered over', 'Hovering over', "Couldn't hover"], weight: 1,
      subject: (c) => nameOf(detailsOf(c)?.target) ?? String(arg(c, 'ref') ?? ''),
      phrase: (n) => n === 1 ? 'hovered once' : `hovered ${n} times`,
    },
    [TOOLS.scroll]: {
      icon: ArrowsDownUpIcon, verbs: ['Scrolled', 'Scrolling', "Couldn't scroll"], weight: 1,
      subject: (c) => [arg(c, 'direction'), nameOf(detailsOf(c)?.target)].filter(Boolean).map(String).join(' in ') || null,
      phrase: (n) => n === 1 ? 'scrolled' : `scrolled ${n} times`,
    },
    [TOOLS.upload]: {
      icon: UploadSimpleIcon, verbs: ['Put files in', 'Putting files in', "Couldn't put files in"], weight: 2,
      verb: (c) => {
        const paths = arg(c, 'paths')
        const picker = !Array.isArray(paths) || !paths.length
        const [done, working, failed] = picker ? ['Opened the file picker for', 'Opening the file picker for', "Couldn't open the file picker for"] : ['Put files in', 'Putting files in', "Couldn't put files in"]
        return c.state === 'error' ? failed : c.state === 'working' ? working : done
      },
      subject: (c) => {
        const paths = arg(c, 'paths')
        const into = nameOf(detailsOf(c)?.target) ?? String(arg(c, 'ref') ?? '')
        return Array.isArray(paths) && paths.length ? <span className="row__arg">{into}<span className="browser-row__into">: {paths.map((p) => String(p).split('/').at(-1)).join(', ')}</span></span> : into
      },
      phrase: (n) => n === 1 ? 'uploaded once' : `uploaded ${n} times`,
    },
    [TOOLS.dialog]: {
      icon: ChatTextIcon, weight: 1,
      verb: (c) => {
        const accept = arg(c, 'accept') === true
        const [done, working, failed] = accept ? ['Accepted a dialog', 'Accepting a dialog', "Couldn't answer a dialog"] : ['Dismissed a dialog', 'Dismissing a dialog', "Couldn't answer a dialog"]
        return c.state === 'error' ? failed : c.state === 'working' ? working : done
      },
      subject: (c) => typeof arg(c, 'text') === 'string' ? JSON.stringify(String(arg(c, 'text'))) : null,
      phrase: (n) => n === 1 ? 'answered a dialog' : `answered ${n} dialogs`,
    },
    [TOOLS.wait]: {
      icon: ClockIcon, verbs: ['Waited', 'Waiting', 'Waited in vain'], weight: 1,
      subject: (c) => {
        const text = arg(c, 'text'), gone = arg(c, 'gone'), url = arg(c, 'url'), ref = arg(c, 'ref'), time = arg(c, 'time')
        return typeof text === 'string' ? `for ${JSON.stringify(text)}` : typeof gone === 'string' ? `for ${JSON.stringify(gone)} to go`
          : typeof url === 'string' ? `for ${url}` : typeof ref === 'string' ? `for ${ref}` : arg(c, 'load') ? 'for the page to load'
          : typeof time === 'number' ? `${time}ms` : null
      },
      phrase: (n) => n === 1 ? 'waited' : `waited ${n} times`,
    },
    [TOOLS.console]: {
      icon: TerminalIcon, verbs: ['Read the console', 'Reading the console', "Couldn't read the console"], subject: () => null, weight: 1,
      body: (c) => c.result && !c.result.isError ? <Output text={c.result.text} className="superego-selectable" /> : undefined,
      phrase: (n) => n === 1 ? 'read the console' : `read the console ${n} times`,
    },
    [TOOLS.network]: {
      icon: PulseIcon, verbs: ['Read the requests', 'Reading the requests', "Couldn't read the requests"], weight: 1,
      subject: (c) => typeof arg(c, 'request') === 'number' ? `#${String(arg(c, 'request'))}` : typeof arg(c, 'match') === 'string' ? String(arg(c, 'match')) : arg(c, 'failed') ? 'failed' : null,
      body: (c) => c.result && !c.result.isError ? <Output text={c.result.text} className="superego-selectable" /> : undefined,
      phrase: (n) => n === 1 ? 'read the requests' : `read the requests ${n} times`,
    },
    [TOOLS.eval]: {
      icon: CodeIcon, verbs: ['Ran script', 'Running script', 'Script failed'], weight: 1,
      subject: (c) => { const js = String(arg(c, 'js') ?? '').replace(/\s+/g, ' ').trim(); return <span className="row__arg">{js.length > 80 ? `${js.slice(0, 79)}…` : js}</span> },
      body: (c) => c.result ? <><Output text={String(arg(c, 'js') ?? '')} className="superego-selectable" /><Output text={c.result.text} className={`superego-selectable ${c.result.isError ? 'is-error' : ''}`} /></> : undefined,
      phrase: (n) => n === 1 ? 'ran script' : `ran script ${n} times`,
    },
  }
}

/** A screenshot: its row, and the image under it, as the agent saw it. */
function Screenshot({ machine, thread, call, result, live }: ToolCallProps) {
  const [open, setOpen] = useState(false)
  const details = detailsOf({ ...(result ? { result } : {}), ...(live ? { live } : {}) })
  const state = result ? (result.isError ? 'error' : 'done') : 'working'
  const image = details?.still && asItem(details.still, `A screenshot of ${details.url}`)
  return (
    <div className={`step step--${state} browser-shot`}>
      <div className="row">
        <CameraIcon className="row__icon" size={14} aria-hidden />
        <span className="row__label">{state === 'error' ? "Couldn't take a screenshot" : state === 'working' ? 'Taking a screenshot' : 'Took a screenshot'}</span>
        {typeof call.arguments.ref === 'string' && details?.target && <span className="row__arg">{nameOf(details.target)}</span>}
        {details && <span className="row__meta">{where(details)}</span>}
      </div>
      {state === 'error' && result && <Output text={result.text} className="is-error superego-selectable" />}
      {image && <ImageFrame machine={machine} thread={thread.id} image={image} onOpen={() => setOpen(true)} className="browser-shot__frame" imgClassName="browser-shot__img" />}
      {open && image && <Lightbox machine={machine} thread={thread.id} images={[image]} start={0} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** What a step is called under its still in the filmstrip. */
const FRAME_LABELS: Record<string, string> = {
  [TOOLS.snapshot]: 'Read', [TOOLS.click]: 'Click', [TOOLS.type]: 'Typed', [TOOLS.press]: 'Key', [TOOLS.navigate]: 'Opened', [TOOLS.screenshot]: 'Screenshot',
  [TOOLS.select]: 'Chose', [TOOLS.hover]: 'Hover', [TOOLS.scroll]: 'Scroll', [TOOLS.upload]: 'Upload', [TOOLS.dialog]: 'Dialog', [TOOLS.wait]: 'Wait',
  [TOOLS.console]: 'Console', [TOOLS.network]: 'Network', [TOOLS.eval]: 'Script',
}

/** A filmstrip's count, as its head says it: "5 steps", and its failures when there are any ("5 steps · 1 failed"). */
export function stripCount(calls: readonly { result?: { isError?: boolean } | undefined }[]): string {
  const failed = calls.filter((c) => c.result?.isError).length
  return `${calls.length} steps${failed ? ` · ${failed} failed` : ''}`
}

/** A run's browser steps past three: where it was, how many, and a still of the page after each; the rows under a fold. */
function Filmstrip({ machine, thread, calls }: ToolGroupProps) {
  const [open, setOpen] = useState<number>()
  const [rowsShown, setRowsShown] = useState(false)
  const all = calls.map((c) => ({ call: c, details: detailsOf(c) }))
  const lastHost = all.map((s) => s.details && URL.parse(s.details.url)?.host).filter(Boolean).at(-1)
  const stills = all.flatMap(({ details }, index) => details?.still ? [{ index, image: asItem(details.still, `${FRAME_LABELS[calls[index]!.call.name]} · ${details.url}`) }] : [])
  const working = calls.some((c) => !c.result)
  const results = Object.fromEntries(calls.flatMap((c) => c.result ? [[c.call.id, c.result]] : []))
  // Kept scrolled to its newest frame as steps arrive, unless scrolled back to an earlier one.
  const frames = useRef<HTMLOListElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    const el = frames.current
    if (el && atEnd.current) el.scrollLeft = el.scrollWidth
  }, [calls.length])
  return (
    <div className="browser-strip">
      <button type="button" className="row browser-strip__head" aria-expanded={rowsShown} onClick={() => setRowsShown(!rowsShown)}>
        <GlobeIcon className="row__icon" size={14} aria-hidden />
        <span className="row__label">{working ? 'Using' : 'Used'}</span>
        {lastHost && <span className="row__arg">{lastHost}</span>}
        <CaretRightIcon className="row__chevron" size={10} weight="bold" aria-hidden />
        <span className="row__meta">{stripCount(calls)}</span>
      </button>
      <ol ref={frames} className="browser-strip__frames" onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 }}>
        {all.map(({ call, details }, index) => {
          const still = stills.find((s) => s.index === index)
          const failed = call.result?.isError
          return (
            <li key={call.call.id} className={`browser-strip__frame ${call.result ? '' : 'is-working'} ${failed ? 'is-failed' : ''}`}>
              {still
                ? <ImageFrame machine={machine} thread={thread.id} image={still.image} onOpen={() => setOpen(stills.indexOf(still))} className="browser-strip__still" imgClassName="browser-strip__img" />
                : <span className="browser-strip__still browser-strip__still--none" aria-hidden>{failed && <XIcon size={16} />}</span>}
              <span className="browser-strip__label" title={details?.target ?? call.call.name}>{FRAME_LABELS[call.call.name] ?? call.call.name}</span>
            </li>
          )
        })}
      </ol>
      {rowsShown && <ToolSteps machine={machine} thread={thread} steps={calls.map((c) => ({ type: 'toolCall', id: c.call.id, name: c.call.name, arguments: c.call.arguments }))} results={results} />}
      {open !== undefined && <Lightbox machine={machine} thread={thread.id} images={stills.map((s) => s.image)} start={open} onClose={() => setOpen(undefined)} />}
    </div>
  )
}

/** The browser tools' rows, outside the run's fold, a run of more than STRIP_AFTER as one filmstrip. */
export function registerSteps(superego: UiApi) {
  const group = { after: STRIP_AFTER, component: Filmstrip }
  for (const [name, row] of Object.entries(rows())) superego.tool(name, row, { fold: false, group })
  superego.tool(TOOLS.screenshot, Screenshot, { fold: false, group })
}
