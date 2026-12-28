// @vitest-environment happy-dom
// A PTY has one terminal to answer what its programs ask (fish waits ten seconds, as it starts, to hear what it is): the
// daemon's. The windows attached, each drawing it with an emulator of its own, only type. So a question is answered once
// however many see it: one, two, none, one that leaves partway, one replayed it later; and what's typed in any of them
// reaches the shell.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { IPty } from '@lydell/node-pty'
import type { GhosttyTerminal } from 'ghostty-web'
import type { Pane } from '@superegotools/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { terminalExtension } from '../src/daemon.ts'
import { Terminal } from '../src/pty.ts'
import terminal from '../src/ui.tsx'
import { stubCanvas } from './canvas.ts'

beforeAll(stubCanvas)

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

/** A terminal running `script`, what's typed reaching it as it is, unechoed: a function that draws it once more, as another window would. */
async function run(script: string) {
  daemon = await testDaemon({ model: 'echo', extensions: [terminalExtension({ shell: () => ({ file: '/bin/bash', args: ['--norc', '--noprofile', '-c', `stty -echo -icanon\n${script}`] }) })] })
  const thread = await daemon.thread(undefined, { title: 'Terminal', cwd: daemon.dataDir })
  const pane = await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: 'terminal' })
  ui = await mountUi({ extensions: [terminal], machines: [daemon] })
  return async () => {
    const drawn = await ui!.render({ pane, thread })
    const text = () => (drawn.find('.terminal-pane__screen') as HTMLElement & { text?: () => string } | null)?.text?.()
    return {
      /** Waits until it shows just `expected`. */
      shows: (expected: string) => ui!.until(() => text() === expected, JSON.stringify(expected), 6000)
        .catch((error: Error) => { throw new Error(`${error.message}; it shows ${JSON.stringify(text())}`) }),
      type: (key: string) => { drawn.find('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true })) },
      close: () => drawn.unmount(),
    }
  }
}

it('answers a program asking for its Device Attributes as it starts, and not again when replayed', async () => {
  const attach = await run(`
printf '\\033['; sleep 0.05; printf 'c'
IFS= read -r -t 5 -d c answer && printf 'answered %q\\n' "$answer" || echo 'no answer'
cat -v`)
  const answered = String.raw`answered $'\E[?62;22'`
  const first = await attach()
  await first.shows(answered)
  await first.close()

  const again = await attach()
  await again.shows(answered)
  again.type('x')
  await again.shows(`${answered}\nx`)
})

it.each([
  ['its Device Attributes', '[c', '^[[?62;22c'],
  ['where the cursor is', '[6n', '^[[2;1R'],
])('answers a program asking for %s once with two windows attached, and takes typing from both', async (_, question, answer) => {
  const attach = await run(`echo ready; read -rn1; printf '\\033${question[0]}'; sleep 0.05; printf '${question.slice(1)}'; cat -v`)
  const [one, two] = [await attach(), await attach()]
  await one.shows('ready')
  await two.shows('ready')
  one.type('g')
  await one.shows(`ready\n${answer}`)
  // Typed after, so any second answer would come before it.
  one.type('x')
  await one.shows(`ready\n${answer}x`)
  two.type('y')
  await one.shows(`ready\n${answer}xy`)
  await two.shows(`ready\n${answer}xy`)
})

it('answers once a question begun with one window there and ended with another', async () => {
  const attach = await run(`echo ready; read -rn1; printf 'half\\033['; read -rn1; printf '6n'; cat -v`)
  const one = await attach()
  await one.shows('ready')
  one.type('g')
  await one.shows('ready\nhalf')
  const two = await attach()
  await two.shows('ready\nhalf')
  await one.close()
  two.type('g')
  await two.shows('ready\nhalf^[[2;5R')
  two.type('x')
  await two.shows('ready\nhalf^[[2;5Rx')
})

it('answers with no window attached', async () => {
  const attach = await run(`echo ready; until [ -e left ]; do sleep 0.05; done; printf '\\033[c'; read -r -t 5 -d c && touch answered; cat -v`)
  const one = await attach()
  await one.shows('ready')
  await one.close()
  const at = (name: string) => join(daemon!.dataDir, name)
  writeFileSync(at('left'), '')
  await daemon!.until(() => existsSync(at('answered')), 'the answer', 10_000)
  const two = await attach()
  await two.shows('ready')
  two.type('x')
  await two.shows('ready\nx')
})

it('goes on without answers when its emulator fails, and says so', () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  let print = (_text: string) => {}
  const pty = { pid: 1, onData: (on: typeof print) => { print = on }, onExit() {}, write: vi.fn() }
  const terminal = new Terminal({
    screen: { write() { throw new Error('unreachable') } } as unknown as GhosttyTerminal,
    launch: () => ({ file: 'sh', args: [], cwd: '/', env: {} }),
    spawn: () => pty as unknown as IPty,
    onStatus() {}, onExit() {},
  })
  terminal.start()
  print('one ')
  print('two')
  expect(terminal.printed).toMatch(/^one .*Programs here get no answers from the terminal any more: unreachable.*\r\n.*two$/s)
  expect(said).toHaveBeenCalledOnce()
  said.mockRestore()
})
