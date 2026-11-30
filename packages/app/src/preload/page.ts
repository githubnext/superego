// The preload of a pane's page (main/web-views.ts), in each of its frames: the page's dialogs (`alert`, `confirm`,
// `prompt`) are the pane's to draw, not Electron's. Electron shows its own native sheet over the window for `alert`
// and `confirm` (and nothing at all for `prompt`, which answers null), and nothing closes that sheet when the answer
// comes some other way: the agent's answer would leave it behind. So the page's own functions are replaced, at the
// start of each document, by ones that ask the main process (a synchronous message: the page waits, as it would on a
// native dialog) and return its answer, once the user (in the pane) or the agent has given it.
//
// Only the three functions are put in the page's world, made from their source alone; what they ask with comes over
// the context bridge, so the page gets no handle on anything else (it could call them itself, as it can `confirm`). A
// page can still reach a native dialog through a frame made before this ran (a fresh `about:blank` one's own
// functions): that's Electron's sheet, as before.
import { contextBridge, ipcRenderer } from 'electron'
import type { PageDialogAnswer } from '../shared/bridge.ts'
import { PAGE_DIALOG } from '../shared/page-dialog.ts'

/** Ask the main process, and wait for the answer: its `accept`, and a prompt's text. */
const ask = (type: 'alert' | 'confirm' | 'prompt', message: unknown, value?: unknown): PageDialogAnswer => {
  const answer = ipcRenderer.sendSync(PAGE_DIALOG, { type, message: message === undefined ? '' : String(message), ...(type === 'prompt' ? { value: value === undefined ? '' : String(value) } : {}) }) as PageDialogAnswer | undefined
  return answer && typeof answer === 'object' ? answer : { accept: false }
}

contextBridge.executeInMainWorld({
  func: (asked: typeof ask) => {
    // As the native ones: own properties of the window, writable, so a page that replaces them still can.
    const define = (name: string, fn: (...args: never[]) => unknown) => Object.defineProperty(window, name, { value: fn, writable: true, configurable: true, enumerable: true })
    define('alert', function alert(message?: unknown) { asked('alert', message) })
    define('confirm', function confirm(message?: unknown) { return asked('confirm', message).accept })
    define('prompt', function prompt(message?: unknown, value?: unknown) {
      const answer = asked('prompt', message, value)
      return answer.accept ? answer.value ?? '' : null
    })
  },
  args: [ask],
})
