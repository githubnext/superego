// @vitest-environment happy-dom
// A thread gone to with its terminal the focused pane: the terminal has the keyboard once it's drawn, in its textarea
// where a paste lands. The pane's screen takes the focus first (the terminal not there yet), and focusing it again as
// the terminal took it fired no focus event: the screen kept it, and a paste went nowhere.
import { afterEach, beforeAll, expect, it } from 'vitest'
import type { Pane } from '@superego/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superego/sdk/testing'
import { terminalExtension } from '../src/daemon.ts'
import terminal from '../src/ui.tsx'

// No canvas here: a 2D context that draws nothing, its glyphs a size.
beforeAll(() => {
  const metrics = { width: 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 }
  const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (set, key) => key in set ? set[key] : key === 'measureText' ? () => metrics
      : key === 'getImageData' ? () => ({ data: [0, 0, 0, 255] }) : () => undefined,
    set: (set, key, value) => { set[key] = value; return true },
  })
  HTMLCanvasElement.prototype.getContext = (() => context) as never
})

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

it('gives the textarea the keyboard as the focused terminal is drawn, and a paste there goes to the shell', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [terminalExtension({ shell: () => ({ file: '/bin/bash', args: ['--norc', '--noprofile'] }) })] })
  const thread = await daemon.thread(undefined, { title: 'Terminal', cwd: daemon.dataDir })
  const pane = await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: 'terminal' })
  await daemon.dispatch('pane.focus', { thread: thread.id, pane: pane.id })
  ui = await mountUi({ window: true, extensions: [terminal], machines: [daemon], select: { thread: thread.id } })
  const screen = () => document.querySelector<HTMLElement & { text?: () => string }>('.terminal-pane__screen')
  const textarea = () => screen()?.querySelector('textarea')
  await ui.until(() => Boolean(textarea()) && Boolean(screen()?.text?.()), 'the terminal drawn')
  await ui.until(() => document.activeElement === textarea(), "the terminal's keyboard")

  // Pasted where the keyboard is (bracketed, so it's run with a Return after).
  const data = new DataTransfer()
  data.setData('text/plain', 'echo "PASTED-$((40+2))"')
  document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  await ui.until(() => screen()!.text!().includes('echo "PASTED-'), 'the paste at the prompt')
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
  await ui.until(() => screen()!.text!().includes('PASTED-42'), 'the paste run')

  // Double-Escape lets go of the keyboard (to the pane's column), Return takes it back into the terminal.
  const column = screen()!.closest<HTMLElement>('[data-column]')!
  const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }))
  press('Escape')
  press('Escape')
  await ui.until(() => document.activeElement === column && document.body.textContent!.includes('↩ to type'), 'the keyboard let go of')
  press('Enter')
  await ui.until(() => document.activeElement === textarea() && !document.body.textContent!.includes('↩ to type'), 'the keyboard back in the terminal')
})
