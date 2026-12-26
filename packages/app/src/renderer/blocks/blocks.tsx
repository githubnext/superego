// Blocks (`@superegotools/protocol`'s blocks.ts) drawn with the window's own components and theme, for whoever drew them:
// an agent (agent-ui), whose presses answer it or message its thread, or an extension's data view, whose buttons run
// its own actions. `<Blocks>` checks them as they land, keeps the inputs' values (across new blocks too, by id), and
// hands what the user does to its host; given an `answer`, it shows that, locked. An html block is a page of its own
// in a sandboxed frame, with no way to the network (see frame.html).
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import {
  blockErrors, colorIsFree, DRAWN_WIDTH, drawnWidth, fillPreview, HEX, initialValues, inputsOf, keptValues, lengthOf, lengthValue, needsSubmit, optionValue, parseLength, picksAnswer,
  previewTemplate, sameValue, showHtmlValue, showValue, swatchColor, swatchValue, tokenOf, tunes, walkBlocks,
  type Block, type BlocksUse, type Button as BlockButton, type ChoiceOption, type InputBlock, type Json, type ListItem, type Reply, type ThreadInfo, type Value,
} from '@superegotools/protocol'
import {
  ArrowCounterClockwiseIcon, ArrowRightIcon, BaseUI, Button, Callout, ChatTextIcon, CheckIcon, WarningIcon, hovering, Select, Slider, StatusGlyph, Switch, TextArea, TextField,
} from '@superegotools/ui'
import type { MachineEntry } from '../../shared/bridge.ts'
import { useImageSource, WebImage, type ImageItem } from '../images.tsx'
import { Lightbox } from '../lightbox.tsx'
import { Markdown } from '../Markdown.tsx'
import { useRegistry } from '../registry.tsx'
import { ThreadRef } from '../thread-ref.tsx'
import { proseCell } from '../table-cells.ts'
import frameUrl from './frame.html?url&no-inline'
import './blocks.css'

/**
 * Who drew the blocks, and so what pressing does: an agent's answer it or message its thread (`reply`; none: they're
 * only shown, as an answered ask_ui is); an extension's run its own actions (`run`, with the button's params and the
 * inputs' values by id).
 */
export type BlocksHost =
  | { by: 'agent'; reply?(reply: Reply): Promise<unknown> }
  | { by: 'extension'; extension: string; run(action: string, params: Json): Promise<unknown> }

export type BlocksProps = {
  machine: MachineEntry
  /** The thread they're of: an agent's, or a `thread` view's. A `window` view has none. */
  thread?: ThreadInfo | undefined
  blocks: Block[]
  host: BlocksHost
  /** The answer given (an agent's): the inputs show it, and nothing can be changed or pressed. */
  answer?: Reply | undefined
  /** The submit button's label, where an agent's inputs need one. */
  submitLabel?: string | undefined
}

/** What the check allows of blocks drawn for `host`, with or without a thread. */
const useOf = (host: BlocksHost, thread: boolean): BlocksUse => host.by === 'agent' ? { by: 'agent' } : { by: 'extension', extension: host.extension, thread }

type Form = {
  machine: MachineEntry
  thread: ThreadInfo | undefined
  blocks: Block[]
  values: Record<string, Value>
  /** What the inputs started at: what ↺, Reset all and holding for the original go back to. */
  initial: Record<string, Value>
  /** The user holds "Hold for original": previews show the inputs as they started. */
  holding: boolean
  hold(on: boolean): void
  set(id: string, value: Value): void
  /** An agent's: send a reply, the inputs' values with what `reply` says over them. */
  act(reply: Partial<Reply>): void
  /** A button pressed: an agent's replies with it; an extension's runs its action. */
  press(button: BlockButton): void
  /**
   * An agent's blocks: their html blocks may answer or message, and what they open is its choice. An extension's html
   * blocks are display only.
   */
  agent: boolean
  /** Nothing can be changed: answered, or only shown. */
  locked: boolean
  answered: boolean
  busy: boolean
  /** The button of the answer given, or of the last reply sent from here (an agent's). */
  done: string | undefined
  /** Picking an option of the (only) choice answers at once. */
  picks: boolean
  /** There's a submit button, so ⏎ in a text field presses it. */
  submits: boolean
  /** Open the image block showing `src` in the lightbox, with the blocks' other images to go through. */
  showImage(src: string): void
}
const FormContext = createContext<Form | undefined>(undefined)
const useForm = () => useContext(FormContext)!

/**
 * The blocks, checked where they land: they come from a machine (another one, perhaps, or another version) that isn't
 * this window's to trust, so blocks that aren't what their host may draw aren't drawn at all, and say why instead.
 */
export function Blocks(props: BlocksProps) {
  const use = useOf(props.host, Boolean(props.thread))
  const errors = useMemo(() => blockErrors(props.blocks, use), [props.blocks, use.by, use.by === 'extension' && use.extension, use.by === 'extension' && use.thread])
  useEffect(() => { if (errors.length) console.error(`Blocks not drawn:\n${errors.join('\n')}`) }, [errors])
  if (errors.length) return <div className="blocks-error">This UI can’t be drawn: {errors[0]}</div>
  return <BlockForm {...props} />
}

function BlockForm({ machine, thread, blocks, host, answer, submitLabel = 'Submit' }: BlocksProps) {
  // The inputs' values, kept by id when new blocks come (a view redrawn, as its source changes).
  const [state, setState] = useState(() => ({ blocks, values: { ...initialValues(blocks), ...answer?.values } }))
  let values = state.values
  if (state.blocks !== blocks) {
    values = keptValues(blocks, state.values)
    setState({ blocks, values })
  }
  const initial = useMemo(() => initialValues(blocks), [blocks])
  const [holding, setHolding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<string>()
  const [error, setError] = useState<string>()
  // The images the blocks show, in order: the lightbox goes through them all, at the one clicked.
  const images = useMemo(() => imagesOf(blocks), [blocks])
  const [shown, setShown] = useState<number>()
  const agent = host.by === 'agent'
  const locked = Boolean(answer) || (agent && !host.reply)
  const submits = agent && needsSubmit(blocks)
  const tuning = tunes(blocks)
  const send = (work: () => Promise<unknown>, button: string | undefined) => {
    setBusy(true)
    setError(undefined)
    work()
      .then(() => { if (agent) setSent(button) })
      .catch((e: Error) => { console.error(e); setError(e.message) })
      .finally(() => setBusy(false))
  }
  const form: Form = {
    machine, thread, blocks, values, initial, holding: holding && !locked, hold: setHolding,
    locked, answered: Boolean(answer), busy, done: agent ? answer?.button ?? sent : undefined,
    picks: agent && picksAnswer(blocks), submits: submits && !locked, agent,
    showImage: (src) => { const at = images.findIndex((image) => image.name === src); if (at >= 0) setShown(at) },
    set: (id, value) => setState((now) => ({ ...now, values: { ...now.values, [id]: value } })),
    act(reply) {
      if (locked || busy || host.by !== 'agent') return
      const full: Reply = { ...reply, values: { ...values, ...reply.values } }
      send(() => host.reply!(full), full.button)
    },
    press(button) {
      if (host.by === 'agent') return form.act({ button: button.id })
      if (busy) return
      // The check made sure there's an action, the extension's own, and that its params don't name an input.
      send(() => host.run(button.action!, { ...button.params, ...values }), button.id)
    },
  }
  return (
    <FormContext.Provider value={form}>
      <div className={`blocks ${locked ? 'is-locked' : ''}`}>
        {/* An answered tuning, compactly, rather than the whole form again. */}
        {answer && tuning ? <Tuned answer={answer} /> : <BlockList blocks={blocks} />}
        {tuning && !locked && <TuneBar />}
        {submits && (answer ? answer.button === 'submit' : !locked) && (
          <div className="blocks-actions">
            <Button variant="primary" disabled={busy || locked} aria-pressed={answer ? true : undefined} onClick={() => form.act({ button: 'submit' })}>
              {answer && <CheckIcon weight="bold" />}{submitLabel}
            </Button>
          </div>
        )}
        {answer?.text !== undefined && <div className="blocks-answer"><ArrowRightIcon /> {answer.text}</div>}
        {error && <div className="blocks-error">{error}</div>}
        {shown !== undefined && images[shown] && <Lightbox machine={machine} thread={thread?.id ?? ''} images={images} start={shown} onClose={() => setShown(undefined)} />}
      </div>
    </FormContext.Provider>
  )
}

function BlockList({ blocks }: { blocks: Block[] }) {
  return <>{blocks.map((block, i) => <BlockView key={i} block={block} />)}</>
}

function BlockView({ block }: { block: Block }): ReactNode {
  switch (block.type) {
    case 'markdown': return <Markdown text={block.text} />
    case 'callout': return (
      <Callout className="blocks-callout" tone={block.tone ?? 'info'} icon={block.tone === 'warn' ? WarningIcon : block.tone === 'success' ? CheckIcon : ChatTextIcon}>
        {block.title && <div className="blocks-callout__title">{block.title}</div>}
        <Markdown text={block.text} />
      </Callout>
    )
    case 'code': return (
      <figure className="blocks-code">
        {block.title && <figcaption>{block.title}</figcaption>}
        <pre><code data-language={block.language}>{block.code}</code></pre>
      </figure>
    )
    case 'table': return (
      <div className="blocks-table">
        <table>
          <thead><tr>{block.columns.map((c, i) => <th key={i} className={proseCell(c.length)}>{c}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, r) => <tr key={r}>{block.columns.map((_, c) => <td key={c} className={proseCell(showCell(row[c]).length)}>{showCell(row[c])}</td>)}</tr>)}</tbody>
        </table>
      </div>
    )
    case 'image': return <BlockImage src={block.src} alt={block.alt} caption={block.caption} />
    case 'list': return <List items={block.items} />
    case 'kv': return (
      <dl className="blocks-kv">
        {block.items.map((item, i) => <div key={i}><dt>{item.label}</dt><dd>{showCell(item.value)}</dd></div>)}
      </dl>
    )
    case 'stack': return <div className="blocks-stack"><BlockList blocks={block.blocks} /></div>
    case 'row': return <Row blocks={block.blocks} />
    case 'card': return (
      <section className="blocks-card">
        {block.title && <h4 className="blocks-card__title">{block.title}</h4>}
        <BlockList blocks={block.blocks} />
      </section>
    )
    case 'divider': return <hr className="blocks-divider" />
    case 'choice': return <Choice block={block} />
    case 'select': return <SelectInput block={block} />
    case 'switch': return <SwitchInput block={block} />
    case 'text': case 'textarea': case 'number': case 'slider': return <FieldInput block={block} />
    case 'buttons': return <Buttons block={block} />
    case 'open': return <Open block={block} />
    case 'html': return <HtmlFrame block={block} />
    case 'length': return <LengthInput block={block} />
    case 'color': return <ColorInput block={block} />
    case 'preview': return <PreviewFrame block={block} />
  }
}

/**
 * Blocks side by side, wrapping: a page among them (html, a preview, a card holding one) keeps the width it's drawn
 * for and goes under the others where there isn't room; the rest share what's left.
 */
function Row({ blocks }: { blocks: Block[] }) {
  const form = useForm()
  return (
    <div className="blocks-row">
      {blocks.map((block, i) => {
        const width = drawnWidth(block, form.blocks)
        return width === undefined ? <BlockView key={i} block={block} /> : <div key={i} className="blocks-row__page" style={{ '--drawn': `${width}px` } as CSSProperties}><BlockView block={block} /></div>
      })}
    </div>
  )
}

const showCell = (value: Value | undefined) => value === null || value === undefined ? '' : typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value)

function Field({ label, children, inline }: { label: string | undefined; children: ReactNode; inline?: boolean }) {
  return (
    <label className={`blocks-field ${inline ? 'is-inline' : ''}`}>
      {label && <span className="blocks-field__label">{label}</span>}
      {children}
    </label>
  )
}

/**
 * A choice: toggle buttons for a few short options, else a list of radios (one) or checkboxes (any), each a group the
 * arrow keys move through. Its value is the picked option's (a single choice; null for none) or the list of them.
 */
function Choice({ block }: { block: Extract<Block, { type: 'choice' }> }) {
  const form = useForm()
  const labelId = useId()
  const value = form.values[block.id]
  const picked = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : typeof value === 'string' ? [value] : []
  const chosen = (option: ChoiceOption) => picked.includes(optionValue(option))
  const [looking, setLooking] = useState<ChoiceOption>()
  const set = (next: string[]) => { if (!form.locked) form.set(block.id, block.multiple ? next : next[0] ?? null) }
  // The only input, a single choice: picking one answers at once (a click, Space or Enter; the arrow keys only move).
  const answer = (option: ChoiceOption) => form.act({ values: { [block.id]: optionValue(option) }, button: 'submit' })
  const picks = form.picks ? { onClick: answer, onEnter: (option: ChoiceOption) => (event: KeyboardEvent) => { if (event.key === 'Enter') answer(option) } } : undefined
  // Buttons for a few short options; a list where they say more; tiles side by side where their previews are the point.
  const style = block.style ?? (block.options.length <= 4 && block.options.every((o) => !o.description && !o.preview && o.label.length <= 24) ? 'buttons' : 'list')
  const preview = (looking ?? block.options.find(chosen))?.preview
  // An option's preview shows while a mouse points at it, not on a tap.
  const look = (option?: ChoiceOption) => (event: PointerEvent) => { if (hovering(event)) setLooking(option) }
  const named = block.label ? { 'aria-labelledby': labelId } : { 'aria-label': block.id }
  const side = style === 'side'
  const option = (option: ChoiceOption) => {
    const text = (
      <>
        <span className={`blocks-option__mark ${block.multiple ? 'is-check' : ''}`}>{chosen(option) && <CheckIcon weight="bold" />}</span>
        <span className="blocks-option__body">
          <span className="blocks-option__label">{option.label}</span>
          {option.description && <span className="blocks-option__description">{option.description}</span>}
        </span>
        {picks && !form.locked && !side && <ArrowRightIcon className="blocks-option__go" />}
      </>
    )
    if (!side) return text
    return (
      <>
        {option.preview && <span className="blocks-tile__look"><BlockView block={option.preview} /></span>}
        <span className="blocks-tile__text">{text}</span>
      </>
    )
  }
  const listClass = side ? 'blocks-choice__side' : 'blocks-choice__list'
  // Tiles as wide as their widest preview is drawn for (a page's default without one), as many to a row as fit.
  const widths = side ? block.options.map((o) => o.preview && drawnWidth(o.preview, form.blocks)).filter((w) => w !== undefined) : []
  const listStyle = side ? { '--drawn': `${widths.length ? Math.max(...widths) : DRAWN_WIDTH}px` } as CSSProperties : undefined
  const optionClass = side ? 'blocks-option blocks-tile' : 'blocks-option'
  return (
    <div className="blocks-choice">
      {block.label && <div className="blocks-field__label" id={labelId}>{block.label}</div>}
      {style === 'buttons' ? (
        <BaseUI.ToggleGroup className="blocks-choice__buttons" {...named} multiple={Boolean(block.multiple)} value={picked} onPointerLeave={look()}
          // A single choice keeps its pick: pressing it again leaves it picked. Where a pick answers, the press does that.
          onValueChange={(next) => { if (!picks && (block.multiple || next.length)) set(next) }}>
          {block.options.map((option, i) => (
            <BaseUI.Toggle key={i} value={optionValue(option)} render={<Button variant={chosen(option) ? 'primary' : 'default'} />}
              disabled={form.locked && !chosen(option) || form.busy} title={option.description} onPointerEnter={look(option)}
              onClick={picks && (() => picks.onClick(option))}>
              {option.label}
            </BaseUI.Toggle>
          ))}
        </BaseUI.ToggleGroup>
      ) : block.multiple ? (
        <BaseUI.CheckboxGroup className={listClass} style={listStyle} {...named} value={picked} disabled={form.locked || form.busy} onValueChange={set} onPointerLeave={look()}>
          {block.options.map((o, i) => (
            <BaseUI.Checkbox.Root key={i} value={optionValue(o)} className={optionClass} onPointerEnter={look(o)} onFocus={() => setLooking(o)}>{option(o)}</BaseUI.Checkbox.Root>
          ))}
        </BaseUI.CheckboxGroup>
      ) : (
        <BaseUI.RadioGroup<string | null> className={listClass} style={listStyle} {...named} value={picked[0] ?? null} disabled={form.locked || form.busy}
          onValueChange={(next) => set(next === null ? [] : [next])} onPointerLeave={look()}>
          {block.options.map((o, i) => (
            <BaseUI.Radio.Root key={i} value={optionValue(o)} className={optionClass} onPointerEnter={look(o)} onFocus={() => setLooking(o)}
              onClick={picks && (() => picks.onClick(o))} onKeyDown={picks?.onEnter(o)}>{option(o)}</BaseUI.Radio.Root>
          ))}
        </BaseUI.RadioGroup>
      )}
      {preview && !form.answered && !side && <div className="blocks-preview"><BlockView block={preview} /></div>}
    </div>
  )
}

function SelectInput({ block }: { block: Extract<Block, { type: 'select' }> }) {
  const form = useForm()
  return (
    <Field label={block.label}>
      <Select options={block.options.map((o) => ({ value: optionValue(o), label: o.label }))} disabled={form.locked}
        value={(form.values[block.id] as string | null) ?? null} onChange={(v) => form.set(block.id, v)} />
    </Field>
  )
}

function SwitchInput({ block }: { block: Extract<Block, { type: 'switch' }> }) {
  const form = useForm()
  return (
    <div className="blocks-field is-inline">
      <Switch label={block.label} checked={form.values[block.id] === true} disabled={form.locked} onChange={(v) => form.set(block.id, v)} />
      <span className="blocks-field__label">{block.label}</span>
    </div>
  )
}

function FieldInput({ block }: { block: Extract<Block, { type: 'text' | 'textarea' | 'number' | 'slider' }> }) {
  const form = useForm()
  const value = form.values[block.id]
  if (form.answered && (block.type === 'text' || block.type === 'textarea')) {
    return <Field label={block.label}><div className="blocks-given">{showValue(block, value)}</div></Field>
  }
  switch (block.type) {
    case 'text': return (
      <Field label={block.label}>
        <TextField value={String(value ?? '')} placeholder={block.placeholder} disabled={form.locked} onChange={(e) => form.set(block.id, e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && form.submits) { e.preventDefault(); form.act({ button: 'submit' }) } }} />
      </Field>
    )
    case 'textarea': return (
      <Field label={block.label}>
        <TextArea rows={3} value={String(value ?? '')} placeholder={block.placeholder} disabled={form.locked} onChange={(e) => form.set(block.id, e.target.value)} />
      </Field>
    )
    case 'number': return (
      <Field label={block.label}>
        <TextField type="number" value={value === null || value === undefined ? '' : String(value)} min={block.min} max={block.max} step={block.step} disabled={form.locked}
          onChange={(e) => form.set(block.id, e.target.value === '' ? null : Number(e.target.value))} />
      </Field>
    )
    case 'slider': return (
      <Field label={block.label}>
        <span className="blocks-slider">
          <Slider label={block.label ?? block.id} min={block.min} max={block.max} step={block.step} value={Number(value ?? block.min)} disabled={form.locked}
            onChange={(v) => form.set(block.id, v)} />
          <output>{String(value ?? block.min)}</output>
        </span>
      </Field>
    )
  }
}

function Buttons({ block }: { block: Extract<Block, { type: 'buttons' }> }) {
  return <div className="blocks-actions">{block.buttons.map((button) => <Press key={button.id} button={button} />)}</div>
}

/** A button: pressed, an agent's answers with its id, an extension's runs its action. A row's are small. */
function Press({ button, small = false }: { button: BlockButton; small?: boolean }) {
  const form = useForm()
  const done = form.done === button.id
  const variant = button.style === 'primary' || done ? 'primary' : small ? 'ghost' : 'default'
  return (
    <Button variant={variant} className={`${small ? 'blocks-list__button' : ''} ${button.style === 'danger' ? 'is-danger' : ''}`}
      disabled={form.busy || form.locked && !done} aria-pressed={done || undefined} onClick={() => form.press(button)}>
      {done && form.locked && <CheckIcon weight="bold" />}{button.label}
    </Button>
  )
}

/** Rows: a status glyph, a title (a thread's links to it, with its own status), a little at the end, buttons, a line under. */
function List({ items }: { items: ListItem[] }) {
  const { machine } = useForm()
  return (
    <ul className="blocks-list">
      {items.map((item, i) => (
        <li key={i} className="blocks-list__item">
          <div className="blocks-list__line">
            {item.status && !item.thread && <StatusGlyph status={{ state: item.status }} />}
            {item.thread
              ? <ThreadRef machine={machine.id} id={item.thread} className="blocks-list__title">{item.title}</ThreadRef>
              : <span className="blocks-list__title">{item.title}</span>}
            {item.detail && <span className="blocks-list__detail">{item.detail}</span>}
            {item.buttons?.map((button) => <Press key={button.id} button={button} small />)}
          </div>
          {item.subtitle && <div className="blocks-list__subtitle">{item.subtitle}</div>}
        </li>
      ))}
    </ul>
  )
}

function Open({ block }: { block: Extract<Block, { type: 'open' }> }) {
  const { machine, thread, agent } = useForm()
  const dispatch = useRegistry().router.dispatch
  const [error, setError] = useState<string>()
  // Any kind the thread offers, with that kind's params: whether it opens is the core's to say, when it's pressed.
  // Only blocks of a thread have pane links (the check refuses them elsewhere).
  const { kind, title, params } = block
  if (!thread) return null
  // An agent's shows what it chose, though the user pressed it: a page elsewhere waits for them all the same (Pane's `by`).
  const open = () => dispatch('pane.open', { thread: thread.id, kind, ...(title ? { title } : {}), ...(params ? { params } : {}), ...(agent ? { by: 'agent' } : {}) }, { machine: machine.id, source: 'blocks' })
    .then(() => setError(undefined), (e: Error) => { console.error(e); setError(e.message) })
  return (
    <span className="blocks-open">
      <button type="button" className="blocks-open__link" onClick={() => void open()}>{block.label}<ArrowRightIcon /></button>
      {error && <span className="blocks-error">{error}</span>}
    </span>
  )
}

/**
 * An image by address (https, data:), or a file in the thread's folder, read from its machine as the window reads any
 * of a thread's images (so it shows on any client, and redraws when the file changes). Blocks of no thread have only
 * addresses (the check refuses paths there). One on the web shows where it's from until the user loads it.
 */
function BlockImage({ src, alt, caption }: { src: string; alt?: string | undefined; caption?: string | undefined }) {
  const { machine, thread, showImage } = useForm()
  const image = useMemo(() => imageOf(src), [src])
  const loaded = useImageSource(machine, thread?.id ?? '', image, true)
  useEffect(() => { if (loaded.broken) console.error(`An image block's ${src} can't be read: ${loaded.problem ?? 'not found'}`) }, [src, loaded.broken, loaded.problem])
  // Drawn, it opens in the lightbox.
  const img = loaded.src
    ? <button type="button" className="blocks-image__open" aria-label={`Open ${alt || src.split('/').at(-1) || 'image'}`} onClick={() => showImage(src)}><img src={loaded.src} alt={alt ?? ''} /></button>
    : <div className="blocks-image__missing">{loaded.broken ? `Image ${loaded.problem ?? 'not found'}` : 'Loading…'}</div>
  return (
    <figure className="blocks-image">
      <WebImage url={src} alt={alt}>{img}</WebImage>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  )
}

/** An image block's image, as the window reads it: an address (https, data:), or a file of the thread's. */
const imageOf = (src: string): ImageItem => /^(data|https?):/.test(src) ? { name: src, url: src } : { name: src, path: src }

/** The images of image blocks, in order (as the lightbox names them: their alt, else file; their caption under). */
function imagesOf(blocks: Block[]): ImageItem[] {
  const found: ImageItem[] = []
  walkBlocks(blocks, (block) => {
    if (block.type !== 'image' || found.some((image) => image.name === block.src)) return
    found.push({ ...imageOf(block.src), alt: block.alt || block.src.split('/').at(-1) || block.src, ...(block.caption ? { caption: block.caption } : {}) })
  })
  return found
}

/** The window's theme as CSS variables, for a frame: every --superego-* the root has, kept current. */
function useThemeCss() {
  const read = () => {
    const style = getComputedStyle(document.documentElement)
    let css = ''
    for (const name of Array.from(style)) if (name.startsWith('--superego-')) css += `${name}:${style.getPropertyValue(name).trim()};`
    return css
  }
  const [css, setCss] = useState(read)
  useEffect(() => {
    // The accent, fonts and text size are set on the root's style; light and dark follow by themselves (light-dark()).
    const observer = new MutationObserver(() => setCss(read()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [])
  return css
}

/**
 * What a frame's message proposes to say for the user, or nothing: it comes from the page's own scripts, which may
 * post anything, so it's checked here (a string to send; a value that's JSON, answered as the block's id).
 */
function proposalOf(data: { kind?: unknown; value?: unknown; text?: unknown }, id: string): Proposal | undefined {
  if (data.kind === 'send') return typeof data.text === 'string' && data.text.trim() ? { reply: { text: data.text }, text: data.text } : undefined
  if (data.kind !== 'reply') return undefined
  let value: Value
  try {
    value = JSON.parse(JSON.stringify(data.value ?? null)) as Value
  } catch (e) {
    console.error(`An html block's reply isn't JSON: ${(e as Error).message}`)
    return undefined
  }
  return { reply: { values: { [id]: value }, button: id }, text: showHtmlValue(value) }
}

type Proposal = { reply: Partial<Reply>; text: string }

/**
 * How long a proposal shows, unchanged, before Send takes a press: a page can't slip it under a click the user was
 * already making on what was there before.
 */
const PROPOSAL_DELAY = 500

/**
 * A page of its own: sandboxed (scripts, nothing else), offline (frame.html), sized to its content. An agent's talks
 * back through `superego.reply`/`send`; an extension's is display only, and the frame is told so (it has neither).
 *
 * The frame's scripts are the agent's, or whatever it copied in, and run beside the helpers that post for them, so
 * nothing the frame says shows the user meant it. What it would say is only proposed: shown here, under the frame, in
 * the window's own controls, and sent when the user presses Send.
 */
/**
 * The heights frames last drew at, by what they drew, at each width: a frame drawn again (an answered ask's preview,
 * drawn anew in the transcript, or as the transcript regroups) starts at its height (at the nearest width it drew at,
 * where not this one) rather than at a guess, so nothing around it moves as it loads. The newest few hundred.
 */
const drawnHeights = new Map<string, Map<number, number>>()
const DRAWN_HEIGHTS = 300
/** What a frame draws: its page, and a preview's values. */
export const drawnKey = (html: string, preview: { html: string; vars: Record<string, string> } | undefined) =>
  `${html}\0${preview ? `${preview.html}\0${JSON.stringify(preview.vars)}` : ''}`
export function rememberHeight(key: string, width: number, height: number) {
  const widths = drawnHeights.get(key) ?? new Map<number, number>()
  drawnHeights.delete(key)
  drawnHeights.set(key, widths.set(Math.round(width), height))
  if (drawnHeights.size > DRAWN_HEIGHTS) drawnHeights.delete(drawnHeights.keys().next().value!)
}
export function heightDrawn(key: string, width: number): number | undefined {
  const widths = drawnHeights.get(key)
  if (!widths) return undefined
  let best: [number, number] | undefined
  for (const [w, h] of widths) if (!best || Math.abs(w - width) < Math.abs(best[0] - width)) best = [w, h]
  return best?.[1]
}

function HtmlFrame({ block, preview }: {
  block: Extract<Block, { type: 'html' }>
  /** A preview's: its template filled and its custom properties, put in place in the page as they change (no reload). */
  preview?: { html: string; vars: Record<string, string> } | undefined
}) {
  const form = useForm()
  const frame = useRef<HTMLIFrameElement>(null)
  const css = useThemeCss()
  const [height, setHeight] = useState(block.height ?? 80)
  // Shown once its page has drawn (until then, its room kept, nothing flashing in it): a frame loads its page anew
  // each time it's drawn.
  const [drawn, setDrawn] = useState(false)
  // Its height as it last drew this, at this width, before it's painted.
  const width = useRef(0)
  useLayoutEffect(() => {
    width.current = frame.current?.clientWidth ?? 0
    const known = block.height ? undefined : heightDrawn(drawnKey(block.html, preview), width.current)
    if (known) setHeight(known)
    setDrawn(false)
  }, [block.html])
  // The latest proposal, numbered so a new one (even the same words) is shown afresh and waits again.
  const [proposal, setProposal] = useState<Proposal & { n: number; html: string }>()
  // The latest of what messages need, without listening again on every change.
  const latest = useRef({ form, css, html: block.html, preview })
  latest.current = { form, css, html: block.html, preview }
  const id = block.id ?? 'html'
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const data = event.data as { superego?: unknown; kind?: unknown; height?: unknown } | null | undefined
      if (!frame.current || event.source !== frame.current.contentWindow || typeof data !== 'object' || !data?.superego) return
      const { form, css, html, preview } = latest.current
      if (data.kind === 'ready') {
        const render = preview ? { html: preview.html, vars: preview.vars, preview: true, replies: false } : { html, replies: form.agent }
        frame.current.contentWindow!.postMessage({ superego: true, kind: 'render', css, ...render }, '*')
      }
      else if (data.kind === 'resize') {
        if (!block.height && typeof data.height === 'number' && Number.isFinite(data.height)) {
          const next = Math.min(Math.max(data.height, 20), 2000)
          setHeight(next)
          rememberHeight(drawnKey(html, preview), frame.current.clientWidth || width.current, next)
        }
        // Drawn: shown from the next frame, at its height.
        requestAnimationFrame(() => setDrawn(true))
      } else if (form.agent && !form.locked && !preview) {
        const next = proposalOf(data, id)
        if (next) setProposal((now) => ({ ...next, n: (now?.n ?? 0) + 1, html }))
      }
    }
    addEventListener('message', receive)
    return () => removeEventListener('message', receive)
  }, [id, block.height])
  useEffect(() => { frame.current?.contentWindow?.postMessage({ superego: true, kind: 'theme', css }, '*') }, [css])
  // A preview's new values, drawn in place: before the page is ready it's rendered with the latest anyway.
  useEffect(() => {
    if (preview) frame.current?.contentWindow?.postMessage({ superego: true, kind: 'update', html: preview.html, vars: preview.vars }, '*')
  }, [preview])
  const shown = proposal && proposal.html === block.html && !form.locked ? proposal : undefined
  return (
    <>
      {/* A new page is a new frame: written once, as it loads. */}
      <iframe key={block.html} ref={frame} className={`blocks-html ${drawn ? 'is-drawn' : ''}`} src={new URL(frameUrl, document.baseURI).href} sandbox="allow-scripts" title={block.id ?? 'html'} style={{ height }} />
      {shown && (
        <FrameProposal key={shown.n} text={shown.text} busy={form.busy} onDiscard={() => setProposal(undefined)}
          onSend={() => { setProposal(undefined); form.act(shown.reply) }} />
      )}
    </>
  )
}

/** What a frame would say for the user, and the window's own Send and Discard for it. Send waits a moment first. */
function FrameProposal({ text, busy, onSend, onDiscard }: { text: string; busy: boolean; onSend(): void; onDiscard(): void }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), PROPOSAL_DELAY)
    return () => clearTimeout(timer)
  }, [])
  const labelId = useId()
  return (
    <div className="blocks-proposal" role="group" aria-labelledby={labelId}>
      <div className="blocks-field__label" id={labelId}>Send from this page?</div>
      <div className="blocks-proposal__text">{text}</div>
      <div className="blocks-actions">
        <Button variant="primary" disabled={!ready || busy} onClick={onSend}>Send</Button>
        <Button onClick={onDiscard}>Discard</Button>
      </div>
    </div>
  )
}

// ── Tuning: lengths, colours, live previews ──────────────────────────────────────────────────────────────────────────

/** Back to where an input started: shown once it's moved from there. */
function ResetValue({ input }: { input: InputBlock }) {
  const form = useForm()
  if (form.locked || sameValue(form.values[input.id], form.initial[input.id])) return <span className="blocks-reset is-idle" aria-hidden />
  const was = showValue(input, form.initial[input.id])
  return (
    <button type="button" className="blocks-reset" title={`Back to ${was}`} aria-label={`${input.label ?? input.id}: back to ${was}`}
      onClick={() => form.set(input.id, form.initial[input.id] ?? null)}>
      <ArrowCounterClockwiseIcon />
    </button>
  )
}

/** A field's label, for inputs of more than one control: named by it, not wrapped in it. */
function Labelled({ label, id, children }: { label: string | undefined; id: string; children: ReactNode }) {
  return (
    <div className="blocks-field" role="group" aria-labelledby={label ? id : undefined}>
      {label && <span className="blocks-field__label" id={id}>{label}</span>}
      {children}
    </div>
  )
}

/**
 * A length: a slider (through its stops, where it has them) and a field for any number, in its unit; the token it sits
 * on, and ↺ once it's moved. Its value is CSS-ready, `20px`.
 */
function LengthInput({ block }: { block: Extract<Block, { type: 'length' }> }) {
  const form = useForm()
  const labelId = useId()
  const { unit, stops, min, max, step } = lengthOf(block)
  const value = form.values[block.id]
  const n = parseLength(value, unit) ?? min
  const set = (next: number) => form.set(block.id, lengthValue(block, next))
  // What's typed, while it's being typed and still says the value: "1." on its way to "1.5" isn't cut back.
  const [draft, setDraft] = useState<string>()
  const nearest = stops.reduce((best, stop, i) => Math.abs(stop - n) < Math.abs(stops[best]! - n) ? i : best, 0)
  const name = block.label ?? block.id
  return (
    <Labelled label={block.label} id={labelId}>
      <span className="blocks-length">
        {stops.length
          ? <Slider label={name} min={0} max={stops.length - 1} step={1} value={nearest} disabled={form.locked}
              valueText={(i) => showValue(block, lengthValue(block, stops[i] ?? 0))} onChange={(i) => set(stops[i] ?? 0)} />
          : <Slider label={name} min={min} max={max} step={step} value={Math.min(max, Math.max(min, n))} disabled={form.locked}
              valueText={(v) => lengthValue(block, v)} onChange={set} />}
        <span className="blocks-length__field">
          <input type="number" aria-label={`${name}, ${unit}`} value={draft !== undefined && Number(draft) === n ? draft : String(n)} step={step} disabled={form.locked}
            onChange={(e) => {
              setDraft(e.target.value)
              const typed = Number(e.target.value)
              if (e.target.value.trim() !== '' && Number.isFinite(typed)) set(typed)
            }}
            onBlur={() => setDraft(undefined)} />
          <span>{unit}</span>
        </span>
        <span className="blocks-token">{tokenOf(block, value)}</span>
        <ResetValue input={block} />
      </span>
    </Labelled>
  )
}

/** A colour: its swatches as a row of radios, a picker for any colour where it's free; what it's called, and ↺. */
function ColorInput({ block }: { block: Extract<Block, { type: 'color' }> }) {
  const form = useForm()
  const labelId = useId()
  const value = typeof form.values[block.id] === 'string' ? form.values[block.id] as string : ''
  const swatches = block.swatches ?? []
  const free = colorIsFree(block)
  const custom = free && !swatches.some((s) => swatchValue(s) === value)
  const name = block.label ?? block.id
  return (
    <Labelled label={block.label} id={labelId}>
      <span className="blocks-color">
        {swatches.length > 0 && (
          <BaseUI.RadioGroup<string | null> className="blocks-swatches" aria-label={name} value={custom ? null : value} disabled={form.locked}
            onValueChange={(next) => { if (next !== null) form.set(block.id, next) }}>
            {swatches.map((swatch) => {
              const v = swatchValue(swatch)
              const called = typeof swatch === 'string' ? v : swatch.label ?? v
              return <BaseUI.Radio.Root key={v} value={v} className="blocks-swatch" aria-label={called} title={called} style={{ '--swatch': swatchColor(swatch) } as CSSProperties} />
            })}
          </BaseUI.RadioGroup>
        )}
        {free && (
          <label className={`blocks-swatch blocks-swatch--free ${custom ? 'is-picked' : ''}`} title="Any colour">
            <input type="color" aria-label={`${name}: any colour`} value={HEX.test(value) ? value : '#808080'} disabled={form.locked}
              onChange={(e) => form.set(block.id, e.target.value)} />
          </label>
        )}
        <span className="blocks-token">{showValue(block, value)}</span>
        <ResetValue input={block} />
      </span>
    </Labelled>
  )
}

/**
 * A live preview: its template filled with the inputs' values (as they started, while the user holds for the
 * original; its own fixed `values` over them), drawn in a sandboxed page that puts each change in place.
 */
function PreviewFrame({ block }: { block: Extract<Block, { type: 'preview' }> }) {
  const form = useForm()
  const template = previewTemplate(block, form.blocks) ?? ''
  const values = { ...(form.holding ? form.initial : form.values), ...block.values }
  const key = JSON.stringify(values)
  // Filled again when what the values say changes, not whenever a new object holds them.
  const filled = useMemo(() => fillPreview(template, values), [template, key])
  const frame = useMemo(() => ({ type: 'html' as const, html: template, ...(block.id ? { id: block.id } : {}), ...(block.height ? { height: block.height } : {}) }), [template, block.id, block.height])
  return <div className={`blocks-live ${form.holding ? 'is-original' : ''}`}><HtmlFrame block={frame} preview={filled} /></div>
}

/**
 * Under what's being tuned, shown once something moved (its room kept before): hold to see it as it started (pointer
 * or Space), or put it all back.
 */
function TuneBar() {
  const form = useForm()
  const moved = inputsOf(form.blocks).some((input) => !sameValue(form.values[input.id], form.initial[input.id]))
  const release = () => form.hold(false)
  // Its room kept from the start, so the card doesn't grow under the slider as it first moves: shown once it has.
  const shown = moved || form.holding
  return (
    <div className={`blocks-tune ${shown ? '' : 'is-idle'}`} aria-hidden={shown ? undefined : true} inert={!shown}>
      <Button variant="ghost" aria-pressed={form.holding} onPointerDown={() => form.hold(true)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release} onBlur={release}
        onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); form.hold(true) } }}
        onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') release() }}>
        Hold for original
      </Button>
      <Button variant="ghost" onClick={() => { for (const input of inputsOf(form.blocks)) form.set(input.id, form.initial[input.id] ?? null) }}>Reset all</Button>
    </div>
  )
}

/** An answered tuning, compactly: the previews (and a picked tile's) at the answer, and each value, what it was struck. */
function Tuned({ answer }: { answer: Reply }) {
  const form = useForm()
  const previews: Block[] = []
  walkBlocks(form.blocks, (block) => {
    if (block.type === 'preview') previews.push(block)
    if (block.type === 'choice' && block.style === 'side') {
      const picked = block.options.find((o) => optionValue(o) === answer.values[block.id])
      if (picked?.preview) previews.push(picked.preview)
    }
  })
  const inputs = inputsOf(form.blocks).filter((input) => input.id in answer.values)
  return (
    <div className="blocks-tuned">
      {previews.length > 0 && <div className="blocks-tuned__looks" style={{ '--drawn': `${Math.max(...previews.map((b) => drawnWidth(b, form.blocks) ?? 0))}px` } as CSSProperties}>{previews.map((block, i) => <BlockView key={i} block={block} />)}</div>}
      <dl className="blocks-tuned__values">
        {inputs.map((input) => {
          const changed = !sameValue(answer.values[input.id], form.initial[input.id]) && form.initial[input.id] !== null
          return (
            <div key={input.id}>
              <dt>{input.label ?? input.id}</dt>
              <dd className="superego-selectable">{changed && <><s>{showValue(input, form.initial[input.id])}</s> → </>}{showValue(input, answer.values[input.id])}</dd>
            </div>
          )
        })}
      </dl>
    </div>
  )
}
