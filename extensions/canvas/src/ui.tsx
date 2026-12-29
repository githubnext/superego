// canvas, UI half: the Canvas pane, a thread's canvas (board.tsx) over its daemon half. Every change is an action of
// the daemon's (moving things, marks, removing frames, a prompt's images); the pictures are read from it as they're
// needed; Send previews what the agent reads, draws the picture of the marks (compose.ts) and sends it all as one message.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  call, copyText, defineUiExtension, has, Markdown, Menu, ModelPicker, PaneMessage, saveFile, SendButton, useDispatch, useLocalState, useMethod, useTabNote, useValue,
  type LinkProps, type MachineEntry, type PaneProps, type SlotProps, type ThreadInfo,
} from '@superegotools/app/ui'
import type { ModelCatalog } from '@superegotools/protocol'
import { HoverCard, ShapesIcon, Switch } from '@superegotools/ui'
import { Board, type BoardProps, type ChoiceProps, type DropPlace, type GenerateMode, type ModelChoiceProps, type PagesAsk, type PromptAsk, type View } from './board.tsx'
import { canCompose, compose } from './compose.ts'
import { batches, readImages } from './files.ts'
import { useCanvasState } from './kept.ts'
import { frameTitle, migrate, type PromptChange } from './model.ts'
import { Pictures } from './pictures.ts'
import { sizeFor, WHOLE } from './sizes.ts'
import { about, CANVAS, frameOf, IMAGE_PROVIDERS, IMAGE_SETTINGS, type ImagesState, modelRef, PANE, pending, plural, SECTION, SHAPED, type Canvas, type Frame } from './shared.ts'
import { ImageModelsSettings } from './settings.tsx'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(superego) {
    // Keep the request until the board has both its data and room to fit the frame.
    const jump = superego.store<{ machine: string; thread: string; frame: string } | null>('jump', null)
    function Pane(props: PaneProps) {
      const to = jump.use()
      const reveal = to?.machine === props.machine.id && to.thread === props.thread.id
        ? { frame: to.frame, done: () => { if (jump.get() === to) jump.set(null) } } : undefined
      return <CanvasPane {...props} reveal={reveal} />
    }
    superego.link({
      match: 'canvas:',
      render: FrameLink,
      async open(href, { machine, thread, openPane }) {
        if (!machine || !thread || !openPane || thread.copy) return 'Open this frame from its original thread.'
        const problem = await openPane(PANE)
        if (problem) return problem
        jump.set({ machine, thread: thread.id, frame: href.slice('canvas:'.length) })
      },
    })
    superego.pane(PANE, { title: 'Canvas', icon: ShapesIcon, component: Pane, menu: true, defaultWidth: (room: number) => Math.round(room * 0.6) })
    superego.slot('details.section', CanvasDetails)
    superego.settings(SECTION, ImageModelsSettings)
  },
})

/** In thread details (⌘I): a compact jump row when this thread has canvas frames or rounds. */
function CanvasDetails({ machine, thread }: SlotProps['details.section']) {
  const dispatch = useDispatch()
  const kept = useValue<Canvas>(machine, CANVAS, { scope: thread.id })
  const canvas = useMemo(() => kept && migrate(kept), [kept])
  if (!canvas) return null
  const frames = canvas.rounds.reduce((sum, round) => sum + round.frames.length, 0)
  if (!frames && !canvas.rounds.length) return null
  const open = () => void dispatch('pane.open', { thread: thread.id, kind: PANE }, { machine: machine.id, source: 'details' })
    .catch((error) => console.error(error))
  return (
    <button type="button" className="threads-details__surface-row" onClick={open}>
      <ShapesIcon size={14} className="threads-details__row-icon" aria-hidden />
      <span className="threads-details__row-label">Canvas</span>
      <span className="threads-details__row-meta">{frames ? plural(frames, 'frame') : plural(canvas.rounds.length, 'round')}</span>
    </button>
  )
}

function FrameLink({ href, children, attributes, title, where: { machine, thread }, open }: LinkProps) {
  const [problem, setProblem] = useState<string>()
  const link = <a {...attributes} href={href} title={problem ?? title}
    onClick={(e) => { e.preventDefault(); void open(e.metaKey || e.ctrlKey).then(setProblem) }}>{children}</a>
  if (!machine || !thread || thread.copy || problem) return <>{link}{problem && <span role="alert"> {problem}</span>}</>
  return <HoverCard side="top" card={<FramePreview machine={machine} thread={thread.id} frame={href.slice('canvas:'.length)} />}>{link}</HoverCard>
}

// HoverCard mounts its contents only after the pointer or keyboard focus settles.
function FramePreview({ machine, thread, frame }: { machine: string; thread: string; frame: string }) {
  const { data, error } = useMethod<{ data: string; mimeType: string }>(machine, 'canvas.snapshot', { thread, frame, size: 256 })
  if (error) { console.error('canvas:', error); return error.message }
  return data ? <img alt={frame} style={{ display: 'block', maxWidth: 240, maxHeight: 180 }} src={`data:${data.mimeType};base64,${data.data}`} /> : frame
}

function CanvasPane({ machine, thread, reveal }: PaneProps & Pick<BoardProps, 'reveal'>) {
  const kept = useValue<Canvas>(machine, CANVAS, { scope: thread.id })
  // One kept in an older shape is drawn in today's, as the daemon reads it for every change.
  const canvas = useMemo(() => kept && migrate(kept), [kept])
  const waiting = canvas ? pending(canvas).length : 0
  useTabNote(waiting ? <span className="canvas-tabnote">{waiting}</span> : null, String(waiting))
  if (!has(machine, 'ext:canvas')) return <PaneMessage>Canvas isn't on {machine.label}.</PaneMessage>
  if (machine.state !== 'connected') return <PaneMessage>{machine.label} is offline.</PaneMessage>
  // One on an older shape keeps its canvas in it: drawn here in today's, what's moved would be laid out apart from it.
  if (!has(machine, SHAPED)) return <PaneMessage>{machine.label}'s Canvas is older than this window's: update or restart Superego there to open it.</PaneMessage>
  if (!canvas) return <PaneMessage>Loading…</PaneMessage>
  return <CanvasView key={`${machine.id}:${thread.id}`} machine={machine} thread={thread} canvas={canvas} reveal={reveal} />
}

/**
 * The frames' pictures, each read from the daemon about as big as it's drawn and only near the view (pictures.ts), as
 * the board says how big it draws them; and why one couldn't be read, shown on its frame until a later try (the next
 * change to the canvas) reads it.
 */
function usePictures(machine: MachineEntry, thread: string, canvas: Canvas) {
  const [, changed] = useReducer((n: number) => n + 1, 0)
  const pictures = useMemo(() => new Pictures({
    async load(frame, size) {
      const shot = await call<{ data: string; mimeType: string; width?: number; height?: number; whole?: boolean }>(machine.id, 'canvas.snapshot', {
        thread, frame, ...(size === WHOLE ? {} : { size }),
      })
      const blob = new Blob([fromBase64(shot.data)], { type: shot.mimeType })
      return { blob, whole: shot.whole ?? true, ...(shot.width && shot.height ? { edge: Math.max(shot.width, shot.height) } : {}) }
    },
    decode,
    changed: () => changed(),
  }), [machine.id, thread])
  useEffect(() => {
    pictures.open()
    return () => pictures.close()
  }, [pictures])
  // Each change to the canvas tries again those that couldn't be read.
  useEffect(() => pictures.retry(), [pictures, canvas])
  const onSizes = useCallback((drawn: Map<string, number>) => {
    const wanted = new Map<string, { frame: string; size: number }>()
    for (const round of canvas.rounds) for (const frame of round.frames) {
      if (frame.snapshot) wanted.set(frame.snapshot, { frame: frame.id, size: sizeFor(drawn.get(frame.id) ?? 0) })
    }
    pictures.want(wanted)
  }, [pictures, canvas])
  return { pictures, onSizes }
}

/** Decode base64 bytes without a per-byte closure: native `Uint8Array.fromBase64` when available, else a tight loop. */
function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as Uint8ArrayConstructor & { fromBase64?: (b64: string) => Uint8Array<ArrayBuffer> }).fromBase64
  if (native) return native.call(Uint8Array, data)
  const bin = atob(data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** Once `url` is decoded, so it's swapped in with no gap: its size. */
async function decode(url: string): Promise<{ width: number; height: number } | undefined> {
  const image = new Image()
  image.decoding = 'async'
  image.src = url
  // One that won't decode here is drawn (or said broken) by the frame all the same.
  await image.decode().catch(() => {})
  return image.naturalWidth && image.naturalHeight ? { width: image.naturalWidth, height: image.naturalHeight } : undefined
}

function CanvasView({ machine, thread, canvas, reveal }: { machine: MachineEntry; thread: ThreadInfo; canvas: Canvas } & Pick<BoardProps, 'reveal'>) {
  const dispatch = useDispatch()
  const [toast, setToast] = useState<string>()
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(undefined), 4000); return () => clearTimeout(t) }, [toast])
  const fail = useCallback((error: unknown) => {
    console.error('canvas:', error)
    setToast((error as Error).message)
  }, [])
  const act = useCallback(<T,>(id: string, params: Record<string, unknown>) =>
    (dispatch(id, { thread: thread.id, ...params }, { machine: machine.id }) as Promise<T>).catch((error: unknown) => { fail(error); return undefined }), [dispatch, machine.id, thread.id, fail])

  /**
   * Pictures dropped or pasted (those in the view's centre): those that won't do said (the rest still added), the rest
   * sent in groups small enough for one message each, the first where they were put and the others after it in the same round.
   */
  const addImages = useCallback(async (files: File[], place: DropPlace) => {
    try {
      const { images, problems } = await readImages(files, { pasted: 'centre' in place })
      if (problems.length) fail(new Error(problems.join(' ')))
      let round: string | undefined
      for (const group of batches(images)) {
        const done = await act<{ round: string }>('canvas.addImages', { images: group, ...(round ? { round } : place) })
        if (!done) return
        round = done.round
      }
    } catch (error) { fail(error) }
  }, [act, fail])

  /** A frame's picture, read from the daemon as it's kept (PNG, JPEG or WebP). */
  const pictureOf = useCallback(async (frame: Frame) => {
    const shot = await call<{ data: string; mimeType: string }>(machine.id, 'canvas.snapshot', { thread: thread.id, frame: frame.id })
    return new Blob([fromBase64(shot.data)], { type: shot.mimeType })
  }, [machine.id, thread.id])
  const copy = useCallback((text: string, said: string) => void copyText(text).then(() => setToast(said), fail), [fail])
  const copyImage = useCallback(async (frame: Frame) => {
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('this window has no clipboard for images (it needs https)')
      // The picture as a promise, so the clipboard's taken in the click (as Safari wants) while it's read.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pictureOf(frame).then(asPng) })])
      setToast(`Copied ${frame.id}'s image`)
    } catch (error) { fail(new Error(`Couldn't copy ${frame.id}'s image: ${(error as Error).message}`)) }
  }, [pictureOf, fail])
  const saveImage = useCallback(async (frame: Frame) => {
    const ext = /\.([a-z0-9]+)$/i.exec(frame.snapshot ?? '')?.[1]?.toLowerCase() ?? 'png'
    const name = `${frame.id}-${slug(frameTitle(frame)) || 'image'}.${ext}`
    try {
      if (await saveFile(name, () => pictureOf(frame))) setToast(`Saved ${name}`)
    } catch (error) { fail(new Error(`Couldn't save ${frame.id}'s image: ${(error as Error).message}`)) }
  }, [pictureOf, fail])

  const { pictures, onSizes } = usePictures(machine, thread.id, canvas)
  const [saved, setSaved] = useCanvasState<View>('view.v4', machine.id, thread.id)
  // Open: the frames selected as Send was pressed.
  const [sending, setSending] = useState<string[] | null>(null)
  // What "Generate more…" makes, as last switched on this canvas; never switched, the board guesses from its frames.
  const [mode, setMode] = useCanvasState<GenerateMode>('generate-mode', machine.id, thread.id)
  // Snap and Show grid are the window's, for every canvas: how the user likes to work, not something of a canvas's.
  const [snap, setSnap] = useLocalState('canvas.snap', true)
  const [grid, setGrid] = useLocalState('canvas.grid', true)
  // The models set up, and those the canvas's prompts have besides: asked again as they're changed in Settings, and as
  // Images is picked, so a key added since shows at once.
  const also = useMemo(() => [...new Set(canvas.rounds.flatMap((r) => r.prompt?.model ? [r.prompt.model] : []))].sort(), [canvas])
  const settings = useValue<{ list: string[] | null; chosen: string | null }>(machine, IMAGE_SETTINGS)
  const images = useMethod<ImagesState>(machine.id, 'canvas.images', { also }, { refresh: `${mode} ${JSON.stringify(settings ?? null)}` })
  if (images.error) console.error('canvas: whether images can be made:', images.error)

  return (
    <div className="canvas-pane">
      <Board
        reveal={reveal}
        canvas={canvas}
        srcOf={(f) => f.snapshot ? pictures.src(f.snapshot) : undefined}
        problemOf={(f) => f.snapshot ? pictures.failed(f.snapshot) : undefined}
        onSizes={onSizes}
        onPlace={(want) => act('canvas.place', { items: [...want].map(([key, p]) => ({ key, ...p })) }).then((done) => done !== undefined)}
        onMark={async (on, shape, text, quote) => (await act<{ id: string }>('canvas.mark', { on, shape, ...(text ? { text } : {}), ...(quote ? { quote } : {}) }))?.id}
        onEditMark={(mark, change) => void act('canvas.editMark', { mark, ...change })}
        onUnmark={(mark) => void act('canvas.unmark', { mark })}
        onRemove={(ids) => void act('canvas.remove', { frames: ids })}
        onEditPrompt={(prompt, change) => void act('canvas.editPrompt', { prompt, ...promptParams(change) })}
        onRunPrompt={(prompt, change) => act('canvas.runPrompt', { prompt, ...promptParams(change ?? {}) })}
        onDuplicatePrompt={(prompt) => void act('canvas.duplicatePrompt', { prompt })}
        onAddImages={(files, place) => void addImages(files, place)}
        onPrompt={(ask: PromptAsk) => void act('canvas.generate', {
          prompt: ask.prompt, from: ask.inputs, n: ask.options.n, width: ask.options.size.width, height: ask.options.size.height,
          quality: ask.options.quality, ...(ask.options.model ? { model: ask.options.model } : {}), ...(ask.options.mode ? { mode: ask.options.mode } : {}), centre: ask.centre,
        })}
        onAsk={(ask: PagesAsk) => void act('canvas.ask', { prompt: ask.prompt, from: ask.inputs, n: ask.n })
          .then((done) => { if (done !== undefined) setToast(`Asked ${thread.title || 'the thread'} for ${ask.n} variant${ask.n === 1 ? '' : 's'}`) })}
        mode={mode ?? undefined}
        onMode={setMode}
        snap={snap}
        onSnap={setSnap}
        grid={grid}
        onGrid={setGrid}
        imageModels={images.data?.models}
        imageModel={images.data?.default}
        imagesBlocked={(model) => {
          const state = images.data
          if (!state) return undefined
          const id = model ?? state.default
          if (!id) return 'No image models are set up: add an OpenAI, Google or OpenRouter key in Settings → Models & Providers, then pick models in Settings → Models & Providers → Image models.'
          const provider = modelRef(id)?.provider
          const ready = provider && state.providers[provider]
          if (!ready) return `Canvas on this machine makes no images with ${id}: update Superego there, or pick another model.`
          return ready.ready ? undefined : ready.why ?? `${IMAGE_PROVIDERS[provider].name}'s images can't be made here.`
        }}
        ModelChoice={ModelMenu}
        onSend={setSending}
        sendPanel={sending ? (
          // Opened again for other frames, Include selection's on again.
          <SendBox key={sending.join(',')} machine={machine} thread={thread} canvas={canvas} selection={sending} onClose={() => setSending(null)}
            onSent={(sent) => { setSending(null); setToast(`Sent ${sentWords(sent)} to ${thread.title || 'the thread'}`) }} />
        ) : undefined}
        markdown={(text, as) => <Markdown text={text} compact={as === 'note'} />}
        view={saved ?? undefined}
        onView={setSaved}
        Choice={MenuChoice}
        Send={SendButton}
        onCopy={copy}
        onCopyImage={(frame) => void copyImage(frame)}
        onSaveImage={(frame) => void saveImage(frame)}
        onRecapture={(frame) => void act('canvas.recapture', { frame })}
        onOpenUrl={(url) => void act('pane.open', { kind: 'browser', params: { url } })}
      />
      {toast && <div className="canvas-pane__toast" role="alert">{toast}</div>}
    </div>
  )
}

/** A prompt's change as its actions take it: a size as its width and height. */
const promptParams = ({ size, ...rest }: PromptChange) => ({ ...rest, ...(size ? { width: size.width, height: size.height } : {}) })

/** A picture as PNG, the one kind every clipboard takes: a JPEG or WebP drawn again on a canvas. */
async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const g = canvas.getContext('2d')
    if (!g) throw new Error('no canvas to turn it into a PNG')
    g.drawImage(bitmap, 0, 0)
    return await new Promise<Blob>((done, fail) => canvas.toBlob((png) => png ? done(png) : fail(new Error('it couldn\'t be made a PNG')), 'image/png'))
  } finally { bitmap.close() }
}

/** A frame's title as a file name's part: `Dense rows` → `dense-rows`. */
const slug = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '')

/** The prompt's choices as Superego's menus: a quiet pill, a menu above it with a check on the current. */
function MenuChoice<T extends string | number>({ label, value, options, onChange }: ChoiceProps<T>) {
  const now = options.find((o) => o.value === value)
  return (
    <Menu.Root>
      <Menu.Trigger className="sc-pill" aria-label={label} title={label}>
        {now?.icon}<span>{now?.short ?? now?.label}</span>
      </Menu.Trigger>
      <Menu.Popup side="top">
        <Menu.RadioGroup value={String(value)} onValueChange={(next: string) => {
          const picked = options.find((o) => String(o.value) === next)
          if (picked) onChange(picked.value)
        }}>
          {options.map((o) => (
            <Menu.RadioItem key={String(o.value)} value={String(o.value)} hint={o.hint} closeOnClick>
              <span className="canvas-choice">{o.icon}{o.label}</span>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Popup>
    </Menu.Root>
  )
}

/**
 * A prompt's image model as Superego's model menu (searchable, by provider): the models set up, then any the canvas's
 * prompts have besides, each that can't be made here saying why.
 */
function ModelMenu({ label, value, models, onChange }: ModelChoiceProps) {
  const catalog = useMemo<ModelCatalog>(() => ({
    models: [...models, ...(models.some((m) => m.id === value) ? [] : [{ id: value, label: value, provider: modelRef(value)?.provider ?? 'openai', ready: true, listed: false }])]
      .map((m) => ({ value: m.id, label: m.label, group: m.listed ? IMAGE_PROVIDERS[m.provider].name : 'Not set up', thinking: [] })),
    default: { thinking: null },
  }), [models, value])
  return <ModelPicker label={label} catalog={catalog} value={value} onChange={(v) => { if (v) onChange(v) }} trigger="sc-pill canvas-model" side="top" />
}

/** What a send takes, in words: "2 notes and 1 frame", "2 frames", "1 note". */
function sentWords({ sent, frames }: { sent: number; frames: number }): string {
  return [...(sent ? [plural(sent, 'note')] : []), ...(frames ? [plural(frames, 'frame')] : [])].join(' and ') || 'nothing'
}

/**
 * Sending the marks, and the frames selected if the user likes (Include selection, on to begin with): a note of the
 * user's own to go with them, if they like, then one message: the note, the marks and frames in words, the picture of
 * the marks drawn on their frames, each selected frame's own picture (the daemon's), and the payload for the agent
 * alone. Enter sends; Escape closes.
 */
function SendBox({ machine, thread, canvas, selection, onClose, onSent }: {
  machine: MachineEntry; thread: ThreadInfo; canvas: Canvas; selection: string[]; onClose(): void; onSent(sent: { sent: number; frames: number }): void
}) {
  const picture = useMemo(canCompose, [])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  // Frames taken off since Send was pressed aren't sent.
  const selected = selection.filter((id) => frameOf(canvas, id))
  const [include, setInclude] = useState(true)
  const frames = include ? selected : []
  const dispatch = useDispatch()
  const marks = pending(canvas)
  const ready = Boolean(marks.length || frames.length)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!busy && !ref.current?.parentElement?.contains(e.target as Node)) onClose() }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [busy, onClose])

  async function send() {
    if (busy || !ready) return
    setBusy(true)
    setError(undefined)
    try {
      const image = picture
        ? await compose(canvas, marks, (frame) => call<{ data: string; mimeType: string }>(machine.id, 'canvas.snapshot', { thread: thread.id, frame })
          .then((s) => `data:${s.mimeType};base64,${s.data}`))
        : undefined
      const attachments = image ? [{ name: 'marks.png', mimeType: 'image/png', data: image }] : []
      const sent = await dispatch('canvas.send', {
        thread: thread.id, attachments, ...(frames.length ? { selection: frames } : {}), ...(note.trim() ? { note: note.trim() } : {}),
      }, { machine: machine.id }) as { sent: number; frames: number }
      onSent(sent)
    } catch (e) {
      console.error('canvas: sending', e)
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="canvas-sendbox" ref={ref} role="dialog" aria-label={`Send to ${thread.title || 'the thread'}`} data-sc-stop onPointerDown={(e) => e.stopPropagation()}>
      <textarea autoFocus value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Anything to add? (optional)"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') onClose()
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
        }} />
      {selected.length > 0 && (
        <div className="canvas-sendbox__pick">
          <span>Include selection <small>{selected.join(', ')}</small></span>
          <Switch checked={include} onChange={setInclude} label="Include selection" disabled={busy} />
        </div>
      )}
      <div className="canvas-sendbox__foot">
        <span className={error ? 'is-error superego-selectable' : ''} role={error ? 'alert' : undefined}>
          {error ?? `To ${thread.title || 'the thread'}`}
        </span>
        <SendButton label={busy ? 'Sending…' : ready ? `Send ${sentWords({ sent: marks.length, frames: frames.length })}` : 'Nothing to send'}
          disabled={busy || !ready} onClick={() => void send()} />
      </div>
    </div>
  )
}
