// @vitest-environment happy-dom
// A thread gone to with its terminal the focused pane: the terminal has the keyboard once it's drawn, in its textarea
// where a paste lands. The pane's screen takes the focus first (the terminal not there yet), and focusing it again as
// the terminal took it fired no focus event: the screen kept it, and a paste went nowhere.
import { afterEach, beforeAll, expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { keyLabel } from '@superegotools/app/ui'
import { daemonMachine, fakeMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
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

it('gives the textarea the keyboard as the focused terminal is drawn, a paste there goes to the shell, and Shift+Escape leaves it', async () => {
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

  // Escape alone is the shell's, at once: `cat -v` shows it in the line it's in, as ^[. Shift+Escape never reaches it,
  // and lets go of the keyboard (to the pane's column, its note saying how back); Return takes it back in.
  const column = screen()!.closest<HTMLElement>('[data-column]')!
  const indicator = () => column.querySelector('.panes__tab .pane-header__keyboard')
  const release = `${keyLabel('shift+escape')} to release`
  await ui.until(() => Boolean(indicator()) && column.textContent!.includes(release), 'the terminal owns the keyboard')
  const press = (key: string, extra: KeyboardEventInit = {}) =>
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...extra }))
  const lines = () => screen()!.text!().split('\n')
  const note = `${keyLabel('enter')} to type`
  // Typed once the shell has given the terminal back to what it runs (it has, by the time `echo` writes): sooner, the
  // shell's line editor still has it raw, and what's typed ahead reaches cat unechoed, Return as ^M, no line ended.
  for (const key of 'echo ready; cat -v') press(key)
  press('Enter')
  await ui.until(() => lines().includes('ready'), 'the shell running the line')
  press('Escape')
  for (const key of 'one') press(key)
  press('Enter')
  await ui.until(() => lines().includes('^[one'), 'Escape in the line, as the shell had it')
  expect(document.activeElement).toBe(textarea())

  const leave = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', shiftKey: true, bubbles: true, cancelable: true })
  let windowSaw = false
  const onWindow = (event: KeyboardEvent) => { if (event === leave) windowSaw = true }
  window.addEventListener('keydown', onWindow)
  document.activeElement!.dispatchEvent(leave)
  window.removeEventListener('keydown', onWindow)
  await ui.until(() => document.activeElement === column && column.textContent!.includes(note), 'the keyboard let go of')
  expect(indicator()).toBeNull()
  expect(column.textContent).not.toContain(release)
  expect(windowSaw).toBe(false)
  press('Enter')
  await ui.until(() => document.activeElement === textarea() && !column.textContent!.includes(note), 'the keyboard back in the terminal')
  expect(indicator()).not.toBeNull()
  for (const key of 'two') press(key)
  press('Enter')
  // Shown as cat gives it back: nothing of Shift+Escape before it.
  await ui.until(() => lines().filter((line) => line.includes('two')).length === 2, 'the next line, as the shell had it')
  expect(lines().filter((line) => line.includes('two'))).toEqual(['two', 'two'])
  // ⌃D is the shell's too, not the window's half-page scroll: cat ends on it, and the shell runs the next line.
  press('d', { ctrlKey: true })
  for (const key of 'echo after') press(key)
  press('Enter')
  await ui.until(() => lines().includes('after'), 'cat ended by ⌃D, the shell running the next line')
  expect(ui.registry.router.router.log().some((e) => e.id === 'scroll.down')).toBe(false)
  column.querySelector<HTMLButtonElement>('.panes__close')!.focus()
  await ui.until(() => !indicator() && !column.textContent!.includes(release), 'a header control has the keyboard')
  expect(column.textContent).not.toContain(note)
})

it('comes back by itself as a machine that was being put away takes work again', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [terminalExtension({ shell: () => ({ file: '/bin/bash', args: ['--norc', '--noprofile'] }) })] })
  const thread = await daemon.thread(undefined, { title: 'Terminal', cwd: daemon.dataDir })
  await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: 'terminal' })
  // A machine an extension owns, its archive this computer's to say.
  const vm = daemonMachine(daemon, 'vm')
  Object.assign(vm.entry, { owner: 'vms', kind: { icon: 'cloud', noun: 'VM' }, thread: thread.id })
  const home = fakeMachine({ features: ['places', 'away'], values: { jobs: {}, held: {} } as never })
  ui = await mountUi({ window: true, extensions: [terminal], machines: [home, vm] })
  // As that computer has it: what's open there is hung up on, and nothing more is let through meanwhile.
  let archiving = false
  let tries = 0
  const open: (() => void)[] = []
  const channel = window.superego.channel!
  window.superego.channel = async (...at) => {
    tries++
    if (archiving) throw new Error('Archiving…')
    const real = await channel(...at)
    return { ...real, onClose: (listener) => { open.push(() => listener('Archiving…')); real.onClose(listener) } }
  }
  const job = (state: string) => ({ [`vm/${thread.id}`]: { id: 'j', token: state, what: 'archive', state, title: 'Commit 2 files before archiving?', since: 1, choices: [] } })
  const screen = () => document.querySelector<HTMLElement & { text?: () => string }>('.terminal-pane__screen')
  const problem = () => document.querySelector('.terminal-pane__problem')?.textContent
  await ui.select({ machine: 'vm', thread: thread.id })
  await ui.until(() => Boolean(screen()?.text?.()), 'the terminal drawn')

  archiving = true
  home.setValue!('jobs', job('asking') as never)
  for (const hangUp of open.splice(0)) hangUp()
  // Nothing to press: it can't be reached till that's over.
  await ui.until(() => problem() === 'Archiving…', 'hung up on')
  home.setValue!('jobs', job('running') as never)
  await ui.settle()
  expect([problem(), tries]).toEqual(['Archiving…', 1])

  archiving = false
  home.setValue!('jobs', {} as never)
  await ui.until(() => tries === 2 && !problem() && Boolean(screen()?.text?.()), 'back by itself')
  // Closed for another reason, it's the user's to press.
  for (const hangUp of open.splice(0)) hangUp()
  await ui.until(() => problem() === 'Archiving…Reconnect', 'Reconnect')
  expect(tries).toBe(2)
})
