// canvas, UI half: the Canvas pane, a thread's canvas (board.tsx) over its daemon half. Every change is an action of
// the daemon's (moving things, marks, removing frames, a prompt's images); the pictures are read from it as they're
// needed; Send previews what the agent reads, draws the picture of the marks (compose.ts) and sends it all as one message.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  call, defineUiExtension, has, Markdown, Menu, PaneMessage, SendButton, useDispatch, useLocalState, useMethod, useTabNote, useValue,
  type MachineEntry, type PaneProps, type ThreadInfo,
} from '@superego/app/ui'
import { ShapesIcon, Switch } from '@superego/ui'
import { Board, type ChoiceProps, type GenerateMode, type PagesAsk, type PromptAsk, type View } from './board.tsx'
import { canCompose, compose } from './compose.ts'
import { batches, readImages } from './files.ts'
import { migrate } from './model.ts'
import { about, CANVAS, frameOf, PANE, pending, type Canvas } from './shared.ts'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.pane(PANE, { title: 'Canvas', icon: ShapesIcon, component: CanvasPane, menu: true, defaultWidth: (room: number) => Math.round(room * 0.6) })
  },
})

function CanvasPane({ machine, thread }: PaneProps) {
  const kept = useValue<Canvas>(machine, CANVAS, { scope: thread.id })
  // One kept in an older shape is drawn in today's, as the daemon reads it for every change.
  const canvas = useMemo(() => kept && migrate(kept), [kept])
  const waiting = canvas ? pending(canvas).length : 0
  useTabNote(waiting ? <span className="canvas-tabnote">{waiting}</span> : null, String(waiting))
  if (!has(machine, 'ext:canvas')) return <PaneMessage>Canvas isn't on {machine.label}.</PaneMessage>
  if (machine.state !== 'connected') return <PaneMessage>{machine.label} is offline.</PaneMessage>
  if (!canvas) return <PaneMessage>Loading…</PaneMessage>
  return <CanvasView machine={machine} thread={thread} canvas={canvas} />
}

/**
 * The frames' pictures, read from the daemon once each and kept as object URLs while the pane is open; and why one
 * couldn't be read, shown on its frame until a later try (the next change to the canvas) reads it.
 */
function usePictures(machine: MachineEntry, thread: string, canvas: Canvas) {
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState<Record<string, string>>({})
  const asked = useRef(new Set<string>())
  const made = useRef<string[]>([])
  useEffect(() => () => { for (const url of made.current) URL.revokeObjectURL(url) }, [])
  useEffect(() => {
    for (const round of canvas.rounds) {
      for (const frame of round.frames) {
        const name = frame.snapshot
        if (!name || asked.current.has(name)) continue
        asked.current.add(name)
        void call<{ data: string; mimeType: string }>(machine.id, 'canvas.snapshot', { thread, frame: frame.id }).then((shot) => {
          const bytes = Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0))
          const url = URL.createObjectURL(new Blob([bytes], { type: shot.mimeType }))
          made.current.push(url)
          setUrls((all) => ({ ...all, [name]: url }))
          setFailed((all) => { if (!(name in all)) return all; const { [name]: _, ...rest } = all; return rest })
        }, (error: Error) => {
          console.error(`canvas: ${frame.id}'s picture: ${error.message}`)
          setFailed((all) => ({ ...all, [name]: error.message }))
          asked.current.delete(name)
        })
      }
    }
  }, [canvas, machine.id, thread])
  return { urls, failed }
}

function CanvasView({ machine, thread, canvas }: { machine: MachineEntry; thread: ThreadInfo; canvas: Canvas }) {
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
   * Pictures dropped or pasted: those that won't do said (the rest still added), the rest sent in groups small enough
   * for one message each, the first where they were put and the others after it in the same round.
   */
  const addImages = useCallback(async (files: File[], place: { at: { x: number; y: number } } | { centre: { x: number; y: number } }, pasted: boolean) => {
    try {
      const { images, problems } = await readImages(files, { pasted })
      if (problems.length) fail(new Error(problems.join(' ')))
      let round: string | undefined
      for (const group of batches(images)) {
        const done = await act<{ round: string }>('canvas.addImages', { images: group, ...(round ? { round } : place) })
        if (!done) return
        round = done.round
      }
    } catch (error) { fail(error) }
  }, [act, fail])

  const pictures = usePictures(machine, thread.id, canvas)
  const [saved, setSaved] = useLocalState<View | null>(`canvas.view.v4.${thread.id}`, null)
  // Open: the frames selected as Send was pressed.
  const [sending, setSending] = useState<string[] | null>(null)
  const [mode, setMode] = useLocalState<GenerateMode>('canvas.generate-mode', 'pages')
  // Asked again as Images is picked: a key set in Settings since shows at once.
  const images = useMethod<{ ready: boolean; why?: string }>(machine.id, 'canvas.images', {}, { refresh: mode })
  if (images.error) console.error('canvas: whether images can be made:', images.error)

  return (
    <div className="canvas-pane">
      <Board
        canvas={canvas}
        srcOf={(f) => f.snapshot ? pictures.urls[f.snapshot] : undefined}
        problemOf={(f) => f.snapshot ? pictures.failed[f.snapshot] : undefined}
        onPlace={(want) => void act('canvas.place', { items: [...want].map(([key, p]) => ({ key, ...p })) })}
        onMark={async (on, shape, text, quote) => (await act<{ id: string }>('canvas.mark', { on, shape, ...(text ? { text } : {}), ...(quote ? { quote } : {}) }))?.id}
        onEditMark={(mark, change) => void act('canvas.editMark', { mark, ...change })}
        onUnmark={(mark) => void act('canvas.unmark', { mark })}
        onRemove={(frames) => void act('canvas.remove', { frames })}
        onAddImages={(files, place, pasted) => void addImages(files, place, pasted)}
        onPrompt={(ask: PromptAsk) => void act('canvas.generate', {
          prompt: ask.prompt, from: ask.inputs, n: ask.options.n, width: ask.options.size.width, height: ask.options.size.height,
          quality: ask.options.quality, centre: ask.centre,
        })}
        onAsk={(ask: PagesAsk) => void act('canvas.ask', { prompt: ask.prompt, from: ask.inputs, n: ask.n })
          .then((done) => { if (done !== undefined) setToast(`Asked ${thread.title || 'the thread'} for ${ask.n} variant${ask.n === 1 ? '' : 's'}`) })}
        mode={mode}
        onMode={setMode}
        imagesBlocked={images.data && !images.data.ready ? images.data.why ?? 'Images need an OpenAI API key or a ChatGPT plan.' : undefined}
        onSend={(selection) => setSending(sending ? null : selection)}
        sendPanel={sending ? (
          <SendBox machine={machine} thread={thread} canvas={canvas} selection={sending} onClose={() => setSending(null)}
            onSent={(sent) => { setSending(null); setToast(`Sent ${sentWords(sent)} to ${thread.title || 'the thread'}`) }} />
        ) : undefined}
        markdown={(text, as) => <Markdown text={text} compact={as === 'note'} />}
        view={saved ?? undefined}
        onView={setSaved}
        Choice={MenuChoice}
        Send={SendButton}
      />
      {toast && <div className="canvas-pane__toast" role="alert">{toast}</div>}
    </div>
  )
}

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

/** What a send takes, in words: "2 notes and 1 frame", "2 frames", "1 note". */
function sentWords({ sent, frames }: { sent: number; frames: number }): string {
  const notes = sent ? `${sent} note${sent === 1 ? '' : 's'}` : ''
  const shown = frames ? `${frames} frame${frames === 1 ? '' : 's'}` : ''
  return [notes, shown].filter(Boolean).join(' and ') || 'nothing'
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
