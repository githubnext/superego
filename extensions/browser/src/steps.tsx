// What the user sees of the agent using a Browser pane's page, beside the page itself (its pointer, overlay.ts): the
// bar over the page while it does (DrivingBar), and its steps in the transcript. Each step is a row like every other
// tool's (`Clicked button "Continue"`, with a crop of the element as it was; `Read the page · 58 elements`, opening to
// what it read; a screenshot shown inline), kept out of the run's fold; a run of more than three becomes a filmstrip of
// the page after each step (Filmstrip), its rows a click away.
import { useState, type ReactNode } from 'react'
import { ImageFrame, Lightbox, Output, ToolSteps, useImageSource, type Driving, type ImageItem, type MachineEntry, type ToolCallProps, type ToolGroupProps, type ToolRow, type ToolRowCall, type UiApi } from '@superego/app/ui'
import { Button, CameraIcon, CaretRightIcon, CursorClickIcon, GlobeIcon, HandIcon, KeyboardIcon, ListBulletsIcon, StopIcon, XIcon } from '@superego/ui'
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
  return (
    <div className="browser-strip">
      <button type="button" className="row browser-strip__head" aria-expanded={rowsShown} onClick={() => setRowsShown(!rowsShown)}>
        <CaretRightIcon className="row__chevron" size={12} aria-hidden />
        <GlobeIcon className="row__icon" size={14} aria-hidden />
        <span className="row__label">{working ? 'Using' : 'Used'}</span>
        {lastHost && <span className="row__arg">{lastHost}</span>}
        <span className="row__meta">{calls.length} steps</span>
      </button>
      <ol className="browser-strip__frames">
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
