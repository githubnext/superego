// studio, UI half: the Studio pane, a thread's canvas (board.tsx) over its daemon half. Every change is an action of
// the daemon's (moving things, marks, removing frames, a prompt's images); the pictures are read from it as they're
// needed; Send previews what the agent reads, draws the picture of the marks (compose.ts) and sends it all as one message.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button, call, defineUiExtension, Dialog, has, Markdown, Menu, PaneMessage, useDispatch, useLocalState, useMethod, useTabNote, useValue,
  type MachineEntry, type PaneProps, type ThreadInfo,
} from '@superego/app/ui'
import { ShapesIcon } from '@superego/ui'
import { Board, type ChoiceProps, type PromptAsk, type View } from './board.tsx'
import { canCompose, compose } from './compose.ts'
import { about, CANVAS, PANE, pending, type Canvas, type Outbox } from './shared.ts'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.pane(PANE, { title: 'Studio', icon: ShapesIcon, component: StudioPane, menu: true, defaultWidth: (room: number) => Math.round(room * 0.6) })
  },
})

function StudioPane({ machine, thread }: PaneProps) {
  const canvas = useValue<Canvas>(machine, CANVAS, { scope: thread.id })
  const waiting = canvas ? pending(canvas).length : 0
  useTabNote(waiting ? <span className="studio-tabnote">{waiting}</span> : null, String(waiting))
  if (!has(machine, 'ext:studio')) return <PaneMessage>Studio isn't on {machine.label}.</PaneMessage>
  if (machine.state !== 'connected') return <PaneMessage>{machine.label} is offline.</PaneMessage>
  if (!canvas) return <PaneMessage>Loading…</PaneMessage>
  return <Studio machine={machine} thread={thread} canvas={canvas} />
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
        void call<{ data: string; mimeType: string }>(machine.id, 'studio.snapshot', { thread, frame: frame.id }).then((shot) => {
          const bytes = Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0))
          const url = URL.createObjectURL(new Blob([bytes], { type: shot.mimeType }))
          made.current.push(url)
          setUrls((all) => ({ ...all, [name]: url }))
          setFailed((all) => { if (!(name in all)) return all; const { [name]: _, ...rest } = all; return rest })
        }, (error: Error) => {
          console.error(`studio: ${frame.id}'s picture: ${error.message}`)
          setFailed((all) => ({ ...all, [name]: error.message }))
          asked.current.delete(name)
        })
      }
    }
  }, [canvas, machine.id, thread])
  return { urls, failed }
}

function Studio({ machine, thread, canvas }: { machine: MachineEntry; thread: ThreadInfo; canvas: Canvas }) {
  const dispatch = useDispatch()
  const [toast, setToast] = useState<string>()
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(undefined), 4000); return () => clearTimeout(t) }, [toast])
  const fail = useCallback((error: unknown) => {
    console.error('studio:', error)
    setToast((error as Error).message)
  }, [])
  const act = useCallback(<T,>(id: string, params: Record<string, unknown>) =>
    (dispatch(id, { thread: thread.id, ...params }, { machine: machine.id }) as Promise<T>).catch((error: unknown) => { fail(error); return undefined }), [dispatch, machine.id, thread.id, fail])

  const pictures = usePictures(machine, thread.id, canvas)
  const [saved, setSaved] = useLocalState<View | null>(`studio.view.v3.${thread.id}`, null)
  const [sending, setSending] = useState(false)

  return (
    <div className="studio">
      <Board
        canvas={canvas}
        srcOf={(f) => f.snapshot ? pictures.urls[f.snapshot] : undefined}
        problemOf={(f) => f.snapshot ? pictures.failed[f.snapshot] : undefined}
        onPlace={(want) => void act('studio.place', { items: [...want].map(([key, p]) => ({ key, ...p })) })}
        onMark={async (frame, shape, text) => (await act<{ id: string }>('studio.mark', { frame, shape, ...(text ? { text } : {}) }))?.id}
        onEditMark={(mark, change) => void act('studio.editMark', { mark, ...change })}
        onUnmark={(mark) => void act('studio.unmark', { mark })}
        onRemove={(frames) => void act('studio.remove', { frames })}
        onPrompt={(ask: PromptAsk) => void act('studio.generate', {
          prompt: ask.prompt, from: ask.inputs, n: ask.options.n, width: ask.options.size.width, height: ask.options.size.height,
          quality: ask.options.quality, centre: ask.centre,
        })}
        onSend={() => setSending(true)}
        markdown={(text) => <Markdown text={text} compact />}
        view={saved ?? undefined}
        onView={setSaved}
        Choice={MenuChoice}
      />
      {toast && <div className="studio__toast" role="alert">{toast}</div>}
      {sending && (
        <SendDialog machine={machine} thread={thread} canvas={canvas} onClose={() => setSending(false)}
          onSent={(n) => { setSending(false); setToast(`Sent ${n} note${n === 1 ? '' : 's'} to ${thread.title || 'the thread'}`) }} />
      )}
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
              <span className="studio-choice">{o.icon}{o.label}</span>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Popup>
    </Menu.Root>
  )
}

function SendDialog({ machine, thread, canvas, onClose, onSent }: {
  machine: MachineEntry; thread: ThreadInfo; canvas: Canvas; onClose(): void; onSent(n: number): void
}) {
  const picture = useMemo(canCompose, [])
  const box = useMethod<Outbox | null>(machine.id, 'studio.outbox', { thread: thread.id, picture }, { refresh: canvas.seq })
  const [tab, setTab] = useState<'prose' | 'json'>('prose')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const dispatch = useDispatch()
  const data = box.data

  async function send() {
    if (!data) return
    setBusy(true)
    setError(undefined)
    try {
      const marks = canvas.marks.filter((m) => data.marks.includes(m.id))
      const image = picture
        ? await compose(canvas, marks, (frame) => call<{ data: string; mimeType: string }>(machine.id, 'studio.snapshot', { thread: thread.id, frame })
          .then((s) => `data:${s.mimeType};base64,${s.data}`))
        : undefined
      const attachments = image ? [{ name: 'marks.png', mimeType: 'image/png', data: image }] : []
      const { sent } = await dispatch('studio.send', { thread: thread.id, attachments }, { machine: machine.id }) as { sent: number }
      onSent(sent)
    } catch (e) {
      console.error('studio: sending', e)
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Dialog onClose={onClose} size="large" className="studio-send"
      title={<span className="studio-send__title">Send to thread <span>{thread.title}</span></span>}
      footer={<>
        <span className="studio-send__foot">{error ?? (picture ? 'One message, with a picture' : 'One message')}</span>
        <Button variant="primary" disabled={!data || busy} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</Button>
      </>}>
      <div className="studio-send__tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'prose'} className={tab === 'prose' ? 'is-on' : ''} onClick={() => setTab('prose')}>As the agent reads it</button>
        <button type="button" role="tab" aria-selected={tab === 'json'} className={tab === 'json' ? 'is-on' : ''} onClick={() => setTab('json')}>Payload (JSON)</button>
      </div>
      <pre className="studio-send__text superego-selectable">
        {box.error ? box.error.message : !data ? (box.loading ? 'Loading…' : 'Nothing to send.') : tab === 'prose' ? data.text : JSON.stringify(data.payload, null, 2)}
      </pre>
    </Dialog>
  )
}
