// Take over and Stop over a page the agent drives: a view of the app's own above the page's, never anything put in the
// page, which can neither see nor press it. No larger than what it draws, so a click beside it is the page's. Its document
// has no script, network or session of the user's; its preload says only `take` and `stop`, taken from that very view.
// It never keeps the keyboard: the window's own copy of the controls (web-view.tsx) has it, and is what a screen reader reads.
import { join } from 'node:path'
import { ipcMain, session, WebContentsView, type IpcMainEvent, type Rectangle, type View } from 'electron'
import { CONTROLS_CSS, CONTROLS_HTML, CONTROLS_MARGIN, DRIVING_CONTROLS, type DrivingControl, type DrivingControlsLook } from '../shared/driving-controls.ts'

const DOCUMENT = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html, body { margin: 0; overflow: hidden; background: transparent; }${CONTROLS_CSS}</style></head><body aria-hidden="true"><div class="driving-controls">${CONTROLS_HTML}</div></body></html>`)}`
/** How long they have to say how large they are before they've failed. */
const READY_MS = 5_000

/** Where they are: over the page at `page` in a window's `content`, at its `zoom`. */
export type ControlsPlace = { content: View; page: Rectangle; zoom: number; look: DrivingControlsLook; shown: boolean }
export type DrivingControls = { place(at: ControlsPlace): void; close(): void }

/** Over a page `size` large as drawn (CSS pixels, at 1): centred at its foot. */
export function controlsBounds(page: Rectangle, size: { width: number; height: number }, zoom: number): Rectangle {
  const width = Math.min(page.width, Math.ceil(size.width * zoom)), height = Math.min(page.height, Math.ceil(size.height * zoom))
  return { x: page.x + Math.round((page.width - width) / 2), y: Math.max(page.y, page.y + page.height - height - Math.round(CONTROLS_MARGIN * zoom)), width, height }
}

/** How the window said they look (`WebViewRect.controls`), or none. */
export function controlsLook(value: unknown): DrivingControlsLook | undefined {
  const look = value as Partial<DrivingControlsLook> | undefined
  if (typeof look?.accent !== 'string' || typeof look.text !== 'string') return undefined
  return { accent: look.accent, text: look.text, narrow: look.narrow === true, tight: look.tight === true, ...(look.focus === 'take' || look.focus === 'stop' ? { focus: look.focus } : {}) }
}

export function serveDrivingControls() {
  /** Each one open, by its contents' id: what it hears from its own document. */
  const open = new Map<number, (op: unknown, width: unknown, height: unknown) => void>()
  ipcMain.on(DRIVING_CONTROLS, (event: IpcMainEvent, op: unknown, width: unknown, height: unknown) => {
    if (event.senderFrame === event.sender.mainFrame) open.get(event.sender.id)?.(op, width, height)
  })

  /** Controls for one page. `press`: the user's; `refocus`: the keyboard given back; `failed`: they can't be drawn. */
  return ({ press, refocus, failed }: { press(control: DrivingControl): void; refocus(): void; failed(): void }): DrivingControls => {
    const ses = session.fromPartition('superego-driving-controls')
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(import.meta.dirname, '../preload/driving-controls.cjs') } })
    const { webContents: contents } = view
    const { id } = contents
    let at: ControlsPlace | undefined
    let parent: View | undefined
    let ready = false
    let size: { width: number; height: number } | undefined
    let said = ''
    let visible = false

    function close() {
      if (!open.delete(id)) return
      clearTimeout(timer)
      parent?.removeChildView(view)
      if (!contents.isDestroyed()) contents.close()
    }
    const fail = (why: string) => {
      if (!open.has(id)) return
      console.error(`The controls over a driven page: ${why}`)
      close()
      failed()
    }
    const timer = setTimeout(() => fail(`not drawn in ${READY_MS / 1000}s`), READY_MS)
    function draw() {
      if (!at) return
      const next = JSON.stringify([at.look, at.zoom])
      if (ready && next !== said) {
        said = next
        contents.send(DRIVING_CONTROLS, at.look, at.zoom)
      }
      const show = at.shown && Boolean(size)
      if (size) view.setBounds(controlsBounds(at.page, size, at.zoom))
      if (parent !== at.content || (show && !visible)) {
        // Added again, it's above the page, wherever the page has been meanwhile.
        if (parent && parent !== at.content) parent.removeChildView(view)
        parent = at.content
        parent.addChildView(view)
      }
      if (show !== visible) view.setVisible(show)
      visible = show
    }

    open.set(id, (op, width, height) => {
      if (op === 'ready') {
        ready = true
        draw()
      } else if (op === 'size' && Number(width) > 0 && Number(height) > 0) {
        clearTimeout(timer)
        size = { width: Number(width), height: Number(height) }
        draw()
      } else if ((op === 'take' || op === 'stop') && visible) press(op)
    })
    view.setVisible(false)
    view.setBackgroundColor('#00000000')
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('focus', refocus)
    contents.on('render-process-gone', (_event, { reason }) => fail(`gone: ${reason}`))
    contents.on('preload-error', (_event, _path, error) => fail(error.message))
    contents.loadURL(DOCUMENT).catch((error: Error) => fail(error.message))
    return { place(next) { at = next; draw() }, close }
  }
}
