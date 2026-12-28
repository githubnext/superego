// The worker thread that answers one PTY's programs (responder.ts): an emulator, told what they print and its size, in
// order, that says what it would type back to each.
import { parentPort, workerData } from 'node:worker_threads'
import { ownEmulator } from './emulator.ts'
import type { Start, Told } from './responder.ts'

const port = parentPort!
const { cols, rows, shown } = workerData as Start
const screen = (await ownEmulator()).createTerminal(cols, rows)
const answers = () => {
  let all = ''
  for (let answer; (answer = screen.readResponse()) !== null;) all += answer
  return all
}

if (shown.length) {
  screen.write(shown)
  // Asked before this PTY was: nobody's waiting.
  answers()
}
port.postMessage('')
port.on('message', (told: Told) => {
  if (told instanceof Uint8Array) screen.write(told)
  else screen.resize(told.cols, told.rows)
  port.postMessage(answers())
})
