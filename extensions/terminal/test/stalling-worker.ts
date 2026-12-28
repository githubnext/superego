// A stand-in for responder-worker.ts that says yes to what it's asked ("?"), fails told "fail", and told "stall" loops
// for good in WebAssembly, as Ghostty's emulator can.
import { parentPort } from 'node:worker_threads'
import type { Told } from '../src/responder.ts'

/** `(func (export "f") (loop (br 0)))` */
const LOOP = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 0x66, 0, 0, 0x0a, 9, 1, 7, 0, 3, 0x40, 0x0c, 0, 0x0b, 0x0b])

parentPort!.postMessage('')
parentPort!.on('message', (told: Told) => {
  const text = told instanceof Uint8Array ? new TextDecoder().decode(told) : ''
  if (text === 'fail') throw new Error('unreachable')
  if (text === 'stall') (new WebAssembly.Instance(new WebAssembly.Module(LOOP)).exports.f as () => void)()
  parentPort!.postMessage(text.includes('?') ? 'yes' : '')
})
