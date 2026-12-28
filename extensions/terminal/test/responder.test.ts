// What answers a PTY's programs (src/responder.ts) lives as long as the PTY, on a thread of its own: one that loops or
// fails is ended and said, once, with the daemon and the shell going on; what waits for it is bounded; a shell started
// again has a new one, that knows the screen; and it goes as the terminal's closed, its shell gone or not, a pane
// closed as its terminal opens too.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IPty } from '@lydell/node-pty'
import { Channels, type Pane } from '@superegotools/protocol'
import { testDaemon } from '@superegotools/sdk/testing'
import { terminalExtension } from '../src/daemon.ts'
import { SCROLLBACK, Terminal } from '../src/pty.ts'
import { Responder, startResponder, type Answering, type Respond } from '../src/responder.ts'
import { IO } from '../src/shared.ts'

let said: ReturnType<typeof vi.spyOn>
beforeEach(() => { said = vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { said.mockRestore() })

/** A PTY that prints and exits when told, and ignores a hangup. */
function fakePty() {
  let onData = (_text: string) => {}
  let onExit = (_exit: { exitCode: number }) => {}
  const pty = {
    pid: 1, write: vi.fn(), pause: vi.fn(), resume: vi.fn(), resize: vi.fn(), kill: vi.fn(),
    onData: (on: typeof onData) => { onData = on }, onExit: (on: typeof onExit) => { onExit = on },
  }
  return { ...pty, as: pty as unknown as IPty, print: (text: string) => onData(text), exit: (exitCode: number) => onExit({ exitCode }) }
}

/** A terminal started, its PTYs (one for each start), and its responders. */
function started(respond: Respond) {
  const ptys: ReturnType<typeof fakePty>[] = []
  const responders: Answering[] = []
  const terminal = new Terminal({
    launch: () => ({ file: 'sh', args: [], cwd: '/', env: {} }),
    spawn: () => { ptys.push(fakePty()); return ptys.at(-1)!.as },
    respond: (options) => { responders.push(respond(options)); return responders.at(-1)! },
    onStatus() {}, onExit() {},
  })
  terminal.start()
  return { terminal, ptys, responders, pty: ptys[0]! }
}

const stalling: Respond = (options) => new Responder(options, { worker: new URL('./stalling-worker.ts', import.meta.url), patience: 1000 })
const typed = (pty: ReturnType<typeof fakePty>) => pty.write.mock.calls.map(([bytes]) => String(bytes)).join('')

it('ends one that loops for good, and says so once: the daemon answers meanwhile, and the shell goes on', async () => {
  const { terminal, pty, responders } = started(stalling)
  pty.print('?')
  await vi.waitFor(() => expect(typed(pty)).toBe('yes'), 5000)
  pty.print('stall')
  // Held back once too much waits for it, though no window is attached.
  pty.print('x'.repeat(SCROLLBACK + 1))
  expect(pty.pause).toHaveBeenCalledOnce()
  terminal.resize(100, 30)
  expect(pty.resize).toHaveBeenCalledWith(100, 30)
  terminal.input(Buffer.from('ls'))
  expect(typed(pty)).toBe('yesls')

  // This thread's timers run while it loops.
  await vi.waitFor(() => expect(terminal.printed).toContain('Programs here get no answers from the terminal until its shell starts again: its emulator stopped responding'), 5000)
  await responders[0]!.close()
  expect(pty.resume).toHaveBeenCalledOnce()
  pty.print('?more')
  expect(terminal.printed).toMatch(/\?more$/)
  expect(typed(pty)).toBe('yesls')
  expect(said).toHaveBeenCalledOnce()
})

it('goes on without one that fails, says so once, and has another once its shell starts again', async () => {
  const { terminal, pty, ptys } = started(stalling)
  pty.print('fail')
  await vi.waitFor(() => expect(terminal.printed).toContain('until its shell starts again: unreachable'), 5000)
  pty.print('?')
  expect(said).toHaveBeenCalledOnce()
  pty.exit(1)
  terminal.input(Buffer.from('x'))
  ptys[1]!.print('?')
  await vi.waitFor(() => expect(typed(ptys[1]!)).toBe('yes'), 5000)
  expect(typed(pty)).toBe('')
  void terminal.kill()
})

it('answers a shell started again from the screen its windows show, not what the one before asked', async () => {
  const { terminal, pty, ptys, responders } = started(startResponder)
  pty.print('one\r\ntwo\r\n\x1b[6n')
  await vi.waitFor(() => expect(typed(pty)).toBe('\x1b[3;1R'), 5000)
  pty.exit(1)
  terminal.input(Buffer.from('x'))
  // Below the line that says it exited.
  ptys[1]!.print('$ \x1b[6n')
  await vi.waitFor(() => expect(typed(ptys[1]!)).toBe('\x1b[5;3R'), 5000)
  expect(responders).toHaveLength(2)
  void terminal.kill()
})

it('takes output and sizes in the order they came', async () => {
  const { terminal, pty } = started(startResponder)
  pty.print('\x1b[999;999H\x1b[6n')
  terminal.resize(100, 30)
  pty.print('\x1b[999;999H\x1b[6n')
  terminal.resize(40, 10)
  pty.print('\x1b[999;999H\x1b[6n')
  await vi.waitFor(() => expect(typed(pty)).toBe('\x1b[24;80R\x1b[30;100R\x1b[10;40R'), 5000)
  void terminal.kill()
})

it("lets go of it as the terminal's closed, though its shell ignores the hangup", () => {
  const close = vi.fn(async () => {})
  const { terminal, pty } = started(() => ({ write: () => new Promise(() => {}), resize() {}, close }))
  pty.print('x'.repeat(SCROLLBACK + 1))
  expect(pty.pause).toHaveBeenCalledOnce()
  void terminal.kill()
  // Read on, so its exit is seen.
  expect(pty.resume).toHaveBeenCalledOnce()
  expect(pty.kill).toHaveBeenCalledWith('SIGHUP')
  expect(close).toHaveBeenCalledOnce()
})

it('leaves no shell behind when its pane closes as a window opens it', async () => {
  const ptys: ReturnType<typeof fakePty>[] = []
  const daemon = await testDaemon({ extensions: [terminalExtension({
    shell: () => ({ file: 'sh', args: [] }), spawn: () => { ptys.push(fakePty()); return ptys.at(-1)!.as },
  })] })
  try {
    const thread = await daemon.thread()
    for (let i = 0; i < 5; i++) {
      const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'terminal' })
      const opened = Channels.of(daemon.peer).open(IO, { thread: thread.id, pane: pane.id, cols: 80, rows: 24 }).catch(() => {})
      await Promise.all([daemon.call('pane.close', { thread: thread.id, pane: pane.id }), opened])
      // What an open still under way would have started.
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(ptys.filter((pty) => !pty.kill.mock.calls.length)).toEqual([])
  } finally { await daemon.close() }
})
