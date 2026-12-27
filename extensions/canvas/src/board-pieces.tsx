// Sub-components of the free canvas board: notes (on the board and in the reading drawer), prompt cards, frames,
// marks/pins, the bottom prompt bar, and the focused frame view. React only, imported by board.tsx.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { keyLabel } from '@superegotools/app/ui'
import { Menu, underFinger } from '@superegotools/ui'
import {
  bareName, IMAGE_PROVIDERS, IMAGE_SIZES, modelRef, plural, referencesProblem, RUN_MODES, shapesOf,
  type Card, type Frame, type ImageModelEntry, type Mark, type Quality, type Round, type RunMode, type Shape, type Viewport,
} from './shared.ts'
import { BOARD_SCALE, failure, frameTitle, isCapturing, isRunning, NOTE_H, type Item, type PromptChange, type Rect } from './model.ts'
import { smoothPath } from './gestures.ts'

export type PromptOptions = { n: number; size: Viewport; quality: Quality; model?: string; mode?: RunMode }
/** What "Generate more" makes: pages, by the agent, or images, by the image model. */
export type GenerateMode = 'pages' | 'images'

export type ChoiceOption<T> = { value: T; label: string; short?: string; hint?: string; icon?: ReactNode }
export type ChoiceProps<T> = { label: string; value: T; options: ChoiceOption<T>[]; onChange(value: T): void }
export type ChoiceComponent = <T extends string | number>(props: ChoiceProps<T>) => ReactNode
export type SendComponent = (props: { label: string; disabled?: boolean; onClick(): void }) => ReactNode
export type ModelChoiceProps = { label: string; value: string; models: ImageModelEntry[]; onChange(model: string): void; Choice?: ChoiceComponent }
export type ModelChoiceComponent = (props: ModelChoiceProps) => ReactNode

/** The board's own things (heads, stickies, notes): drawn BOARD_SCALE times their CSS size, from their top left. */
export const boardScaled = { transform: `scale(${BOARD_SCALE})`, transformOrigin: '0 0' } as const

/** Where a popover beside a pin starts (from the pin) and how wide it is, kept inside a board `room` wide. */
export function besidePin(x: number, room: number, gap: number, width: number): { left: number; width: number } {
  const w = Math.max(160, Math.min(width, room - 24))
  return { width: w, left: Math.min(gap, Math.max(12 - x, room - 12 - w - x)) }
}

/** The image models as a Choice: those set up, each with its provider's name, and the one picked even if it isn't. */
function PlainModelChoice({ label, value, models, onChange, Choice = PillChoice }: ModelChoiceProps) {
  const options = [...models, ...(models.some((m) => m.id === value) ? [] : [modelInfo(models, value)])]
    .map((m) => ({ value: m.id, label: m.label, hint: IMAGE_PROVIDERS[m.provider]?.name ?? m.provider }))
  return <Choice label={label} value={value} onChange={onChange} options={options} />
}

function PlainSend({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick(): void }) {
  return <button type="button" className="sc-send" disabled={disabled} onClick={onClick} aria-label={label}>↑</button>
}

/** The shapes an image is made in, and its qualities: as the prompt box and a prompt on the board offer them. */
const SHAPES: { label: string; size: Viewport }[] = IMAGE_SIZES.map(({ label, width, height }) => ({ label, size: { width, height } }))
const SHAPE_OPTIONS = SHAPES.map((s, i) => ({ value: i, label: s.label, icon: <Aspect size={s.size} /> }))
const QUALITY_OPTIONS = [{ value: 'low' as const, label: 'Draft', hint: 'fast' }, { value: 'medium' as const, label: 'Good' }, { value: 'high' as const, label: 'Best', hint: 'slow' }]
/** What a model takes when it isn't known yet (the models not heard of): everything, so nothing's hidden that shouldn't be. */
const UNKNOWN: ImageModelEntry['caps'] = { ratios: IMAGE_SIZES.map((s) => s.ratio), qualities: QUALITY_OPTIONS.map((q) => q.value), references: { min: 0, max: 16 } }
/** A model as the board knows it: set up (or asked about), else its id alone, taking anything. */
const modelInfo = (models: ImageModelEntry[] | undefined, id: string): ImageModelEntry => models?.find((m) => m.id === id)
  ?? { id, label: bareName(id), provider: modelRef(id)?.provider ?? 'openai', caps: UNKNOWN, ready: true, listed: false }
/**
 * What a prompt picks with a model: the shapes it makes and the qualities it has (as options), why it can't be made from
 * these references, and a change picking it makes (its shape and quality, where the model has neither).
 */
function fitTo(info: ImageModelEntry | undefined, now: { size: number; quality: Quality; references: number }) {
  const shapes = info ? shapesOf(info.caps) : [0, 1, 2]
  const qualities = info ? info.caps.qualities : UNKNOWN.qualities
  return {
    shapes: SHAPE_OPTIONS.filter((o) => shapes.includes(o.value)),
    qualities: QUALITY_OPTIONS.filter((q) => qualities.includes(q.value)),
    references: info && referencesProblem(info, now.references),
    /** The shape (an index of SHAPES) and quality picking `next` takes: as now, where it has them. */
    picking(next: ImageModelEntry) {
      const s = shapesOf(next.caps)
      const q = next.caps.qualities
      return { size: s.length && !s.includes(now.size) ? s[0]! : now.size, quality: q.length && !q.includes(now.quality) ? q.at(-1)! : now.quality }
    },
  }
}
/** How several images are made from the prompt: rewritten into directions, or as written. */
const RUN_MODE_OPTIONS = (Object.keys(RUN_MODES) as RunMode[]).map((value) => ({ value, label: RUN_MODES[value].label, hint: RUN_MODES[value].about }))
/** In place of the quality, for a model without: why there's none to pick. */
const NoQuality = ({ label }: { label: string }) => (
  <span className="sc-pnode__hint sc-noquality" title={`${label} makes its images in one quality.`}>No quality setting</span>
)
/** In place of the shape, for a model that picks its own. */
const OwnShape = ({ label }: { label: string }) => (
  <span className="sc-pnode__hint sc-noquality" title={`${label} picks the shape of its images itself.`}>Its own shape</span>
)

/** What a note's Markdown holds that the board may cut: a table, and its questions (list items after "Questions"). */
export function noteFacts(text: string): { table: boolean; questions: number } {
  const table = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/m.test(text)
  const after = /^\s*(?:#+\s*|\*\*)?Questions\b.*$/im.exec(text)
  let questions = 0
  if (after) {
    for (const line of text.slice(after.index + after[0].length).split('\n')) {
      if (/^\s*([-*+]|\d+[.)])\s+\S/.test(line)) questions++
      else if (line.trim() && !/^\s{2,}\S/.test(line)) { if (questions) break }
    }
  }
  return { table, questions }
}

/**
 * The agent's card on the board: a note no taller than NOTE_H, its Markdown cut there and faded, with what it holds
 * past the cut (a table, its questions) and "Read all". Pressed, it opens in the drawer; it's not selected as text here.
 */
export const NoteView = memo(function NoteView({ item, rect, measure, open, markdown }: {
  item: Extract<Item, { kind: 'card' }>; rect: Rect; measure: (key: string) => (el: HTMLElement | null) => void; open: boolean
  markdown(text: string, as: 'note' | 'read'): ReactNode
}) {
  const inner = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const el = inner.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const read = () => setCut(el.scrollHeight > el.clientHeight + 1)
    read()
    const o = new ResizeObserver(read)
    o.observe(el)
    if (el.firstElementChild) o.observe(el.firstElementChild)
    return () => o.disconnect()
  }, [])
  const markdownRef = useRef(markdown)
  markdownRef.current = markdown
  const body = useMemo(() => markdownRef.current(item.card.text, 'note'), [item.card.text])
  const facts = useMemo(() => noteFacts(item.card.text), [item.card.text])
  const ref = useMemo(() => measure(item.key), [measure, item.key])
  return (
    <article className={`sc-note${cut ? ' is-cut' : ''}${open ? ' is-open' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w / BOARD_SCALE, ...boardScaled, maxHeight: NOTE_H }} ref={ref} data-sc-item={item.key}>
      <div className="sc-note__body" ref={inner}>
        <div>
          <div className="sc-note__who">✦ {item.round.n ? 'Agent' : 'My read'}</div>
          {body}
        </div>
      </div>
      {cut && (
        <div className="sc-note__foot">
          {facts.table && <span className="sc-note__fact">▦ table</span>}
          {facts.questions > 0 && <span className="sc-note__fact">{facts.questions} question{facts.questions === 1 ? '' : 's'}</span>}
          <span className="sc-note__more">Read all →</span>
        </div>
      )}
    </article>
  )
})

/** A note read in full: selectable, at the screen's size whatever the zoom; its round's frames to go to; ‹ › to the others. */
export function NoteReader({ as, card, round, at, of, body, srcOf, marks, number, onComment, onGo, onFrame, onClose }: {
  as: 'drawer' | 'sheet'; card: Card; round: Round; at: number; of: number; body: ReactNode; srcOf(f: Frame): string | undefined
  /** The user's marks on this note, and the pending ones' numbers. */
  marks: Mark[]; number: Map<string, number>
  /** Say something about words picked in it: they, the words said, and how far down the note they are (0–1). */
  onComment(quote: string, text: string, y: number): void
  onGo(d: number): void; onFrame(id: string): void; onClose(): void
}) {
  const ref = useRef<HTMLElement>(null)
  const text = useRef<HTMLDivElement>(null)
  // Words picked in the note: a Comment button by them, then a field for what to say.
  const [pick, setPick] = useState<{ quote: string; top: number; left: number; y: number; writing: boolean } | undefined>()
  useEffect(() => { ref.current?.focus({ preventScroll: true }); setPick(undefined) }, [card.id])
  const picked = () => {
    const sel = window.getSelection()
    const words = sel?.toString().trim() ?? ''
    const el = text.current
    if (!sel || !words || !el || !sel.rangeCount || !el.contains(sel.anchorNode)) { setPick((p) => p?.writing ? p : undefined); return }
    const r = sel.getRangeAt(0).getBoundingClientRect()
    const body = el.parentElement!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    setPick({ quote: words.length > 300 ? `${words.slice(0, 299)}…` : words, top: r.bottom - body.top + el.parentElement!.scrollTop + 6, left: Math.max(0, r.left - body.left), y: (r.top - box.top) / Math.max(box.height, 1), writing: false })
  }
  // A finger picks words with the system's handles, with no mouseup at the end: the pick is read once it settles.
  const pickedNow = useRef(picked)
  pickedNow.current = picked
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | undefined
    const changed = () => {
      if (!underFinger()) return
      clearTimeout(settle)
      settle = setTimeout(() => pickedNow.current(), 300)
    }
    document.addEventListener('selectionchange', changed)
    return () => { document.removeEventListener('selectionchange', changed); clearTimeout(settle) }
  }, [])
  return (
    <aside className={`sc-reader is-${as}`} ref={ref} tabIndex={-1} aria-label={`${round.n ? `Round ${round.n}` : 'Brief'}: the agent's note`}
      data-sc-stop data-sc-scroll onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('textarea, input')) return
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
        if (e.key === 'ArrowLeft' && of > 1) onGo(-1)
        if (e.key === 'ArrowRight' && of > 1) onGo(1)
      }}>
      <div className="sc-reader__bar">
        {as === 'sheet' && <button type="button" className="sc-btn is-quiet" onClick={onClose}>← Board</button>}
        <b>{round.n ? `Round ${round.n}` : 'Brief'}</b><span>{round.kind}</span>
        <span className="sc-spacer" />
        {of > 1 && <>
          <button type="button" className="sc-x" aria-label="Previous note" onClick={() => onGo(-1)}>‹</button>
          <span className="sc-reader__n">{at + 1} of {of}</span>
          <button type="button" className="sc-x" aria-label="Next note" onClick={() => onGo(1)}>›</button>
        </>}
        {as === 'drawer' && <button type="button" className="sc-x" aria-label="Close" onClick={onClose}>×</button>}
      </div>
      <div className="sc-reader__body">
        {round.frames.length > 0 && (
          <div className="sc-reader__frames">
            {round.frames.map((f) => (
              <button key={f.id} type="button" className="sc-chip" title={frameTitle(f)} onClick={() => onFrame(f.id)}>
                {srcOf(f) ? <img src={srcOf(f)} alt="" /> : null}<span>{f.id}</span>
              </button>
            ))}
            {round.from?.length ? <span className="sc-reader__from">from {round.from.join(', ')}</span> : null}
          </div>
        )}
        <div className="sc-reader__text superego-selectable" ref={text} onMouseUp={picked} onKeyUp={picked}>{body}</div>
        {pick && !pick.writing && (
          <button type="button" className="sc-btn sc-reader__comment" style={{ top: pick.top, left: pick.left }}
            onMouseDown={(e) => e.preventDefault()}
            // A finger's tap would clear the words picked before its click: it writes as it lands.
            onPointerDown={(e) => { if (e.pointerType === 'touch') { e.preventDefault(); setPick({ ...pick, writing: true }) } }}
            onClick={() => setPick({ ...pick, writing: true })}>Comment</button>
        )}
        {pick?.writing && (
          <div className="sc-reader__write" style={{ top: pick.top }}>
            <PinField initial="" placeholder={`About “${pick.quote.length > 60 ? `${pick.quote.slice(0, 59)}…` : pick.quote}”…`} onDone={(said) => {
              setPick(undefined)
              if (said?.trim()) onComment(pick.quote, said.trim(), pick.y)
            }} />
          </div>
        )}
        {marks.length > 0 && (
          <div className="sc-reader__marks">
            <div className="sc-reader__marks-head">Your notes on this</div>
            {marks.map((m) => (
              <div key={m.id} className={`sc-reader__mark is-${m.status}`}>
                <span className="sc-pin__dot">{number.get(m.id) ?? (m.status === 'resolved' ? '✓' : '•')}</span>
                <div className="superego-selectable">
                  {m.quote && <q>{m.quote}</q>}
                  {m.text && <p>{m.text}</p>}
                  {m.note && <p className="sc-reader__reply"><b>Agent</b> {m.note}</p>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}

/**
 * A prompt on the board, as a card: its words (edited in place, kept as the field's left), its references (each to take
 * out, or all swapped for the images selected), how many images and of what shape and quality, and Run, which makes more
 * after what it made before. Its controls are its own; the rest of it moves and selects it as any item. Making images,
 * it says so; a run that couldn't start, or made nothing, says why.
 */
export const PromptView = memo(function PromptView({ item, rect, measure, frameById, srcOf, references, Choice = PillChoice, ModelChoice = PlainModelChoice, blocked, models, defaultModel, onEditPrompt, onRunPrompt, onDuplicatePrompt, onRemovePrompt, onCopyPrompt }: {
  item: Extract<Item, { kind: 'prompt' }>; rect: Rect; measure: (key: string) => (el: HTMLElement | null) => void
  frameById: Map<string, Frame>; srcOf(f: Frame): string | undefined
  /** The selected images, to make it from instead. */
  references: string[]; Choice?: ChoiceComponent; ModelChoice?: ModelChoiceComponent; blocked?: ReactNode
  /** The models it picks from; unknown yet, none's picked. */
  models?: ImageModelEntry[]
  /** The model it runs with when it doesn't say (none: none set up). */
  defaultModel?: string
  onEditPrompt?(prompt: string, change: PromptChange): void
  onRunPrompt?(prompt: string, change?: PromptChange): Promise<unknown> | void
  onDuplicatePrompt?(prompt: string): void
  onRemovePrompt?: (id: string) => void; onCopyPrompt?: (text: string) => void
}) {
  const p = item.prompt
  const onEdit = onEditPrompt ? (change: PromptChange) => onEditPrompt(item.id, change) : undefined
  const onRun = onRunPrompt ? (change?: PromptChange) => onRunPrompt(item.id, change) : undefined
  const onDuplicate = onDuplicatePrompt ? () => onDuplicatePrompt(item.id) : undefined
  const onRemove = onRemovePrompt ? () => onRemovePrompt(item.id) : undefined
  const onCopy = onCopyPrompt ? () => onCopyPrompt(p.text) : undefined
  const ref = useMemo(() => measure(item.key), [measure, item.key])
  const [draft, setDraft] = useState(p.text)
  // While it's typed in, the field is the user's: words that come from elsewhere wait till it's left.
  const typing = useRef(false)
  useEffect(() => { if (!typing.current) setDraft(p.text) }, [p.text])
  const [starting, setStarting] = useState(false)
  const said = draft.trim()
  const changed = said !== p.text
  const runnable = Boolean(said || (p.variants?.length && !changed))
  const busy = isRunning(p) || starting
  const error = failure(p)
  const commit = () => { typing.current = false; if (changed && onEdit) onEdit({ text: said }) }
  const count = p.variants?.length ?? p.n
  const model = p.model ?? defaultModel
  const info = model ? modelInfo(models, model) : undefined
  const size = Math.max(0, SHAPES.findIndex((s) => s.size.width === p.size.width && s.size.height === p.size.height))
  const fit = fitTo(info, { size, quality: p.quality, references: p.inputs.length })
  // Why it can't run: its provider's (no key), else its references' (more than its model takes, or none it needs).
  const stop = blocked ?? fit.references
  const pickModel = (id: string) => {
    const next = fit.picking(modelInfo(models, id))
    onEdit?.({ model: id, ...(next.size !== size ? { size: SHAPES[next.size]!.size } : {}), ...(next.quality !== p.quality ? { quality: next.quality } : {}) })
  }
  const run = () => {
    if (!onRun || !runnable || busy || stop) return
    typing.current = false
    setStarting(true)
    void Promise.resolve(onRun(changed ? { text: said } : undefined)).finally(() => setStarting(false))
  }
  const swap = onEdit && references.length > 0 && references.join() !== p.inputs.join()
  return (
    <section className={`sc-pnode${busy ? ' is-busy' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w / BOARD_SCALE, ...boardScaled }} ref={ref} data-sc-item={item.key} aria-label={`Prompt ${p.id}`}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) e.stopPropagation() }}>
      <header className="sc-pnode__head">
        <span className="sc-pnode__kind">✦ Prompt</span>
        <span className="sc-pnode__id">{p.id}</span>
        {busy && <span className="sc-pnode__state" role="status">Generating…</span>}
      </header>
      <textarea className="sc-pnode__text" data-sc-stop data-sc-scroll value={draft} rows={2} readOnly={!onEdit} aria-label={`What ${p.id} makes`}
        placeholder={p.variants?.length ? `Its ${p.variants.length} variants' own prompts (its brief wasn't kept)` : 'Describe what to make…'}
        onChange={(e) => { typing.current = true; setDraft(e.target.value) }} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run() }
          if (e.key === 'Escape') e.currentTarget.blur()
        }} />
      <div className="sc-pnode__refs">
        {p.inputs.map((id) => {
          const f = frameById.get(id)
          const src = f && srcOf(f)
          return (
            <span key={id} className="sc-chip" title={f ? frameTitle(f) : id}>
              {src ? <img src={src} alt="" /> : null}<span>{id}</span>
              {onEdit && <button type="button" data-sc-stop aria-label={`Remove reference ${id}`} onClick={() => onEdit({ inputs: p.inputs.filter((x) => x !== id) })}>×</button>}
            </span>
          )
        })}
        {swap && (
          <button type="button" className="sc-btn is-quiet sc-pnode__use" data-sc-stop onClick={() => onEdit!({ inputs: references })}>
            {p.inputs.length ? 'Use' : 'Make from'} {plural(references.length, 'selected image')}
          </button>
        )}
        {!p.inputs.length && !swap && <span className="sc-pnode__hint">No references: select images to make it from them</span>}
      </div>
      <div className="sc-pnode__row" data-sc-stop>
        {onEdit ? <>
          <Choice label="How many" value={count} onChange={(v) => onEdit({ n: Number(v) })}
            options={[...new Set([1, 2, 3, 4, count])].map((k) => ({ value: k, label: `${k} image${k > 1 ? 's' : ''}`, short: p.variants?.length && k === count ? `${k} variants` : `×${k}` }))} />
          {count > 1 && (
            <Choice label="Several images" value={p.variants?.length ? 'variants' : p.mode ?? 'variants'} onChange={(v) => onEdit({ mode: v as RunMode })}
              options={RUN_MODE_OPTIONS} />
          )}
          {fit.shapes.length
            ? <Choice label="Shape" value={size} onChange={(v) => onEdit({ size: SHAPES[Number(v)]!.size })} options={fit.shapes} />
            : <OwnShape label={info!.label} />}
          {models && model && <ModelChoice label="Model" value={model} models={models} onChange={pickModel} Choice={Choice} />}
          {fit.qualities.length
            ? <Choice label="Quality" value={p.quality} onChange={(v) => onEdit({ quality: v as Quality })} options={fit.qualities} />
            : <NoQuality label={info!.label} />}
        </> : <span className="sc-pnode__hint">{count} × {SHAPES[size]!.label.toLowerCase()}{fit.qualities.length ? `, ${p.quality}` : ''}{info ? `, ${info.label}` : ''}</span>}
      </div>
      {error && !busy && <p className="sc-pnode__error superego-selectable" role="alert">{error}</p>}
      {/* Why it can't run here, unless its last run said so already. */}
      {stop && !error && <p className="sc-pnode__hint">{stop}</p>}
      <div className="sc-pnode__foot" data-sc-stop>
        {onRun && (
          <button type="button" className="sc-btn is-primary" disabled={!runnable || busy || Boolean(stop)} onClick={run}
            title={`${p.made ? 'Make more after its images' : 'Make its images'} (${keyLabel('mod+enter')})`}>
            {p.made ? 'Run again' : 'Run'}
          </button>
        )}
        <span className="sc-spacer" />
        {onDuplicate && <button type="button" className="sc-btn is-quiet" onClick={onDuplicate}>Duplicate</button>}
        {(onCopy || onRemove) && (
          <Menu.Root>
            <Menu.Trigger className="sc-btn is-quiet sc-pnode__more" aria-label={`More for ${p.id}`}>⋯</Menu.Trigger>
            <Menu.Popup>
              {onCopy && <Menu.Item disabled={!p.text} onClick={onCopy}>Copy prompt</Menu.Item>}
              {onRemove && <Menu.Item onClick={onRemove}>Delete prompt</Menu.Item>}
            </Menu.Popup>
          </Menu.Root>
        )}
      </div>
    </section>
  )
})

export const FrameView = memo(function FrameView({ item, rect, src, problem }: { item: Extract<Item, { kind: 'frame' }>; rect: Rect; src?: string; problem?: string }) {
  const f = item.frame
  const making = f.added ? 'Adding…' : f.kind === 'image' ? 'Generating…' : 'Capturing…'
  // A picture being read (it's read as it nears the view) is a blank page meanwhile.
  const capturing = isCapturing(f)
  const error = failure(f)
  const none = capturing ? making
    : error ? <>Couldn't {f.added ? 'add' : f.kind === 'image' ? 'make' : 'capture'} it: {error}</>
    : problem ? <>Couldn't load its picture: {problem}</>
    : f.snapshot ? null
    : 'No picture yet'
  return (
    <figure className={`sc-frame${f.pick ? ` is-${f.pick}` : ''}${capturing ? ' is-making' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} data-sc-item={item.key}>
      {src && !capturing ? <img src={src} alt={frameTitle(f)} draggable={false} decoding="sync" />
        : <div className={`sc-frame__none${error || problem ? ' is-error superego-selectable' : ''}`} role={error || problem ? 'alert' : undefined}>{none}</div>}
    </figure>
  )
})

export function InkMark({ shape, r, className, id }: { shape: Shape; r: Rect; className: string; id: string }) {
  if (shape.kind === 'ellipse') {
    const x = r.x + shape.x * r.w, y = r.y + shape.y * r.h, w = shape.w * r.w, h = shape.h * r.h
    return <ellipse className={className} data-sc-mark={id} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} />
  }
  if (shape.kind === 'pen') {
    return <path className={className} data-sc-mark={id} d={smoothPath(shape.points.map(([px, py]) => [r.x + px * r.w, r.y + py * r.h]))} />
  }
  return null
}

export const Pin = memo(function Pin({ mark, x, y, room, n, open, selected, onOpen, onClose, onSave, onDelete }: {
  mark: Mark; x: number; y: number; room: number; n?: number; open: boolean; selected: boolean
  onOpen(): void; onClose(): void; onSave(text: string): void; onDelete(): void
}) {
  const editable = mark.status === 'pending'
  return (
    <div className={`sc-pin is-${mark.status}${selected ? ' is-selected' : ''}`} style={{ transform: `translate3d(${x}px, ${y}px, 0)` }} data-sc-stop>
      <button type="button" className="sc-pin__dot" onClick={() => open ? onClose() : onOpen()} title={mark.text}>
        {n ?? (mark.status === 'resolved' ? '✓' : '•')}
      </button>
      {open && (
        <div className="sc-thread" style={besidePin(x, room, 32, 260)} onPointerDown={(e) => e.stopPropagation()}>
          <div className="sc-thread__head">
            <span>{mark.status === 'pending' ? `Note ${n}, not sent yet` : mark.status === 'sent' ? 'Sent to the agent' : 'Resolved'}</span>
            <button type="button" className="sc-x" aria-label="Close" onClick={onClose}>×</button>
          </div>
          {mark.quote && <q className="sc-thread__quote superego-selectable">{mark.quote}</q>}
          {editable ? <PinField initial={mark.text ?? ''} placeholder={mark.shape.kind === 'note' ? 'Say what should change…' : 'What about this?'} onDone={(t) => { if (t !== undefined && t !== (mark.text ?? '')) onSave(t); onClose() }} />
            : <p className="sc-thread__text superego-selectable">{mark.text}</p>}
          {mark.note && <p className="sc-thread__reply superego-selectable"><b>Agent</b> {mark.note}</p>}
          {editable && <div className="sc-thread__foot"><button type="button" className="sc-btn is-quiet" onPointerDown={(e) => e.preventDefault()} onClick={onDelete}>Delete</button></div>}
        </div>
      )}
    </div>
  )
})

export function PinField({ initial, placeholder, style, onDone }: { initial: string; placeholder?: string; style?: React.CSSProperties; onDone(text: string | undefined): void }) {
  const done = useRef(false)
  const finish = (v: string | undefined) => { if (done.current) return; done.current = true; onDone(v) }
  return (
    <textarea className="sc-field" autoFocus defaultValue={initial} placeholder={placeholder} rows={3} style={style}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') finish(undefined)
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(e.currentTarget.value) }
      }} />
  )
}

const MODES: Record<GenerateMode, { label: string; about: string }> = {
  pages: { label: 'Pages', about: 'the agent makes a round of pages' },
  images: { label: 'Images', about: 'made by the image model' },
}

/**
 * "Generate more…": a prompt and the selected frames, as pages the agent makes (a message to the thread) or images the
 * image model makes; which is a switch in its head. Images say why they can't be made, when they can't.
 */
export const PromptBar = memo(function PromptBar({ inputs, srcOf, onDrop, onPages, onImages, modes, mode: asked, guess, onMode, imagesBlocked, models, defaultModel, Choice = PillChoice, ModelChoice = PlainModelChoice, Send = PlainSend }: {
  inputs: Frame[]; srcOf(f: Frame): string | undefined; onDrop(id: string): void
  onPages(prompt: string, n: number): void; onImages(prompt: string, options: PromptOptions): void
  /** What it makes: as the user last switched it (`mode`), else as the canvas suggests (`guess`). */
  modes: GenerateMode[]; mode?: GenerateMode; guess?: GenerateMode; onMode?(mode: GenerateMode): void; imagesBlocked?(model: string | undefined): ReactNode
  /** The models to pick from (unknown yet: none's picked), and the one images are made with until another's picked: Settings'. */
  models?: ImageModelEntry[]
  defaultModel?: string
  Choice?: ChoiceComponent; ModelChoice?: ModelChoiceComponent; Send?: SendComponent
}) {
  const [own, setOwn] = useState<GenerateMode | undefined>()
  const want = own ?? asked ?? guess ?? modes[0]!
  const mode = modes.includes(want) ? want : modes[0]!
  const pick = (m: GenerateMode) => { setOwn(m); onMode?.(m) }
  const [text, setText] = useState('')
  const [variants, setVariants] = useState(3)
  const [n, setN] = useState(1)
  const [size, setSize] = useState(0)
  const [quality, setQuality] = useState<Quality>('low')
  const [runMode, setRunMode] = useState<RunMode>('variants')
  // Picked here, the model's the user's; until then, the default (which follows Settings).
  const [picked, setPicked] = useState<string | undefined>()
  const model = picked ?? defaultModel
  const info = model ? modelInfo(models, model) : undefined
  const usable = inputs.filter((f) => !isCapturing(f))
  const fit = fitTo(info, { size, quality, references: usable.length })
  const pickModel = (id: string) => {
    const next = fit.picking(modelInfo(models, id))
    setPicked(id)
    setSize(next.size)
    setQuality(next.quality)
  }
  const blocked = mode === 'images' ? imagesBlocked?.(picked) ?? fit.references : undefined
  const submit = () => {
    if (!text.trim() || blocked) return
    if (mode === 'pages') onPages(text.trim(), variants)
    else onImages(text.trim(), { n, size: SHAPES[size]!.size, quality, ...(picked ? { model: picked } : {}), ...(n > 1 ? { mode: runMode } : {}) })
    setText('')
  }
  const them = usable.length === 1 ? 'it' : `these ${usable.length}`
  const placeholder = mode === 'pages'
    ? usable.length ? `What should the next round try, from ${them}?` : 'What should the next round try?'
    : usable.length ? `Describe a change to ${them}…` : 'Describe a new image…'
  return (
    <div className="sc-gen" data-sc-stop onPointerDown={(e) => e.stopPropagation()}>
      <div className="sc-gen__head">
        <b>Generate more…</b><span className="sc-gen__about">{MODES[mode].about}</span>
        {modes.length > 1 && (
          <span className="sc-seg sc-gen__modes" role="radiogroup" aria-label="What to make">
            {modes.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={m === mode} className={m === mode ? 'is-on' : ''} onClick={() => pick(m)}>{MODES[m].label}</button>
            ))}
          </span>
        )}
      </div>
      <div className="sc-prompt">
        {usable.length > 0 && (
          <div className="sc-prompt__inputs">
            {usable.map((f) => (
              <span key={f.id} className="sc-chip" title={frameTitle(f)}>
                {srcOf(f) ? <img src={srcOf(f)} alt="" /> : null}
                <span>{f.id}</span>
                <button type="button" aria-label={`Leave ${f.id} out`} onClick={() => onDrop(f.id)}>×</button>
              </span>
            ))}
          </div>
        )}
        <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() }
            if (e.key === 'Escape') (e.currentTarget as HTMLTextAreaElement).blur()
          }} />
        <div className="sc-prompt__row">
          {mode === 'pages' ? (
            <Choice label="How many" value={variants} onChange={(v) => setVariants(Number(v))}
              options={[1, 2, 3, 4, 5].map((k) => ({ value: k, label: `${k} variant${k > 1 ? 's' : ''}`, short: `×${k} variant${k > 1 ? 's' : ''}` }))} />
          ) : <>
            <Choice label="How many" value={n} onChange={(v) => setN(Number(v))}
              options={[1, 2, 3, 4].map((k) => ({ value: k, label: `${k} image${k > 1 ? 's' : ''}`, short: `×${k}` }))} />
            {n > 1 && <Choice label="Several images" value={runMode} onChange={(v) => setRunMode(v as RunMode)} options={RUN_MODE_OPTIONS} />}
            {fit.shapes.length
              ? <Choice label="Shape" value={size} onChange={(v) => setSize(Number(v))} options={fit.shapes} />
              : <OwnShape label={info!.label} />}
            {models && model && <ModelChoice label="Model" value={model} models={models} onChange={pickModel} Choice={Choice} />}
            {fit.qualities.length
              ? <Choice label="Quality" value={quality} onChange={(v) => setQuality(v as Quality)} options={fit.qualities} />
              : <NoQuality label={info!.label} />}
          </>}
          <span className="sc-prompt__hint">{usable.length ? 'From the selection' : 'Select frames to use them'}</span>
          <Send label="Generate" disabled={!text.trim() || Boolean(blocked)} onClick={submit} />
        </div>
      </div>
      {blocked && <div className="sc-gen__note" role="note">{blocked}</div>}
    </div>
  )
})

/** A pill showing the choice; pressed, a menu above it. */
export function PillChoice<T extends string | number>({ label, value, options, onChange }: ChoiceProps<T>) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [open])
  const now = options.find((o) => o.value === value)
  return (
    <span className="sc-choice" ref={ref}>
      <button type="button" className={`sc-pill${open ? ' is-open' : ''}`} aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        title={label} onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); e.stopPropagation() } }}>
        {now?.icon}<span>{now?.short ?? now?.label}</span>
        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden><path d="M1.5 3l2.5 2.5L6.5 3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <span className="sc-menu" role="listbox" aria-label={label}>
          <span className="sc-menu__label">{label}</span>
          {options.map((o) => (
            <button key={String(o.value)} type="button" role="option" aria-selected={o.value === value}
              className={o.value === value ? 'is-on' : ''} onClick={() => { onChange(o.value); setOpen(false) }}>
              <span className="sc-menu__check">{o.value === value ? '✓' : ''}</span>
              {o.icon}<span>{o.label}</span>{o.hint && <em>{o.hint}</em>}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

/** A shape's glyph: a little box of its aspect. */
function Aspect({ size }: { size: Viewport }) {
  const k = 11 / Math.max(size.width, size.height)
  const w = size.width * k, h = size.height * k
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className="sc-aspect"><rect x={(14 - w) / 2} y={(14 - h) / 2} width={w} height={h} rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
}

export function frameNavigation(frames: Frame[], at: Frame, onGo: (id: string) => void) {
  const i = frames.findIndex((f) => f.id === at.id)
  const go = (d: number) => onGo(frames[(i + d + frames.length) % frames.length]!.id)
  return { i, go }
}

export function Focus({ frames, at, srcOf, onGo, onClose, onUse, canPrompt }: {
  frames: Frame[]; at: Frame; srcOf(f: Frame): string | undefined; onGo(id: string): void; onClose(): void; onUse(id: string): void; canPrompt: boolean
}) {
  const { i, go } = frameNavigation(frames, at, onGo)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  const src = srcOf(at)
  const [fit, setFit] = useState<'fit' | 'width'>('fit')
  return (
    <div className="sc-focus" ref={ref} tabIndex={-1} data-sc-stop onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
        if (e.key === 'ArrowLeft') go(-1)
        if (e.key === 'ArrowRight') go(1)
      }}>
      <div className="sc-focus__bar">
        <button type="button" className="sc-btn is-quiet" onClick={onClose}>← Back</button>
        <div className="sc-focus__title">
          <button type="button" aria-label="Previous" onClick={() => go(-1)}>‹</button>
          <b>{frameTitle(at)}</b><span>{i + 1} of {frames.length}</span>
          <button type="button" aria-label="Next" onClick={() => go(1)}>›</button>
        </div>
        <div className="sc-focus__right">
          <span className="sc-focus__size">{at.viewport.width} × {at.viewport.height}</span>
          <span className="sc-seg">
            <button type="button" className={fit === 'fit' ? 'is-on' : ''} onClick={() => setFit('fit')}>Fit</button>
            <button type="button" className={fit === 'width' ? 'is-on' : ''} onClick={() => setFit('width')}>Width</button>
          </span>
        </div>
      </div>
      <div className={`sc-focus__stage is-${fit}`} data-sc-scroll>
        {src ? <img src={src} alt={frameTitle(at)} /> : <div className="sc-frame__none">No picture yet</div>}
      </div>
      <div className="sc-focus__about">
        <span className="sc-focus__id">{at.id}</span>
        {at.prompt ? <span className="superego-selectable">“{at.prompt}”{at.inputs?.length ? <> from {at.inputs.join(', ')}</> : null}{at.model ? <em> · {at.model}</em> : null}</span>
          : <span className="superego-selectable">{at.added ? `${at.label}, added` : at.url}</span>}
        {canPrompt && <button type="button" className="sc-btn" onClick={() => onUse(at.id)}>Use in a prompt</button>}
      </div>
    </div>
  )
}
