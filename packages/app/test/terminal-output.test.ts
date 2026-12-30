// @vitest-environment happy-dom
// TerminalOutput: what a command printed as lines in its colours, and what it does as the text grows or changes.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TerminalOutput } from '../src/renderer/sdk-ui.ts'
import { appendTerminal, parseLine, terminalTail } from '../src/renderer/terminal-text.ts'

let root: Root
let host: HTMLElement
beforeEach(() => { host = document.createElement('div'); root = createRoot(host) })
afterEach(() => act(() => root.unmount()))

const draw = (text: string) => act(() => root.render(createElement(TerminalOutput, { text })))
const lines = () => [...host.querySelector('.terminal-output')!.children].map((line) => line.textContent)
const span = (text: string) => [...host.querySelectorAll('span')].find((s) => s.textContent === text)!

describe('TerminalOutput', () => {
  it('draws selectable lines in the theme’s colours, a style carried to the next line, other escapes dropped', () => {
    draw('\u001b]0;title\u0007$ build\r\n\u001b[1;31mfailed\nstill\u001b[0m \u001b[92mok\u001b[2K\u001b[39m\n\nend')
    expect(host.querySelector('.terminal-output')!.classList.contains('superego-selectable')).toBe(true)
    expect(lines()).toEqual(['$ build', 'failed', 'still ok', '\u200b', 'end'])
    for (const text of ['failed', 'still']) expect(span(text).getAttribute('style')).toMatch(/--superego-terminal-red.*font-weight: 600/)
    expect(span('ok').getAttribute('style')).toContain('--superego-terminal-bright-green')
  })

  it('shows a redrawn line as last drawn, and ends without an empty line', () => {
    draw('10%\r50%\r100%\ndone\n')
    expect(lines()).toEqual(['100%', 'done'])
  })

  it('keeps the colours of a redrawn line while it’s being written', () => {
    let text = ''
    for (const [chunk, line] of [['\u001b[3', ''], ['2m10%', '10%'], ['\r', '10%'], ['50%', '50%'], ['\r100%', '100%']] as const) {
      draw(text += chunk)
      if (line) expect(span(line).getAttribute('style')).toContain('--superego-terminal-green')
    }
    draw(text += '\u001b[0m\rdone')
    expect(span('done').getAttribute('style')).toBeNull()
    draw(text + '\nnext')
    expect(lines()).toEqual(['done', 'next'])
    for (const line of ['done', 'next']) expect(span(line).getAttribute('style')).toBeNull()
  })

  it('goes on from what it had as the text grows, an escape cut in two too, and starts over for another', () => {
    draw('one\n\u001b[3')
    const first = host.querySelector('.terminal-output')!.firstChild
    draw('one\n\u001b[32mtwo\u001b[0m\nthr')
    draw('one\n\u001b[32mtwo\u001b[0m\nthree')
    expect(lines()).toEqual(['one', 'two', 'three'])
    expect(host.querySelector('.terminal-output')!.firstChild).toBe(first)
    expect(span('two').getAttribute('style')).toContain('--superego-terminal-green')
    draw('other')
    expect(lines()).toEqual(['other'])
    draw('')
    expect(lines()).toEqual([])
  })
})

it('reads 256 and 24-bit colours', () => {
  expect(parseLine('\u001b[38;5;9ma\u001b[48;5;196mb\u001b[38;2;1;2;3mc').runs.map((r) => r.style)).toEqual([
    { fg: 'var(--superego-terminal-bright-red)' },
    { fg: 'var(--superego-terminal-bright-red)', bg: 'rgb(255, 0, 0)' },
    { fg: 'rgb(1, 2, 3)', bg: 'rgb(255, 0, 0)' },
  ])
})

it('applies the colours and resets of what a carriage return overwrote', () => {
  const green = { fg: 'var(--superego-terminal-green)' }
  // Set before the return, and carried to the next line.
  expect(parseLine('\u001b[32m10%\r50%\r100%\r')).toEqual({ runs: [{ text: '100%', style: green }], style: green })
  // Reset before the return, whether set in the line or before it.
  expect(parseLine('\u001b[32m10%\u001b[0m\r100%')).toEqual({ runs: [{ text: '100%', style: {} }], style: {} })
  expect(parseLine('10%\u001b[0m\r100%', green)).toEqual({ runs: [{ text: '100%', style: {} }], style: {} })
  // Only in part.
  expect(parseLine('\u001b[1;32m10%\u001b[22m\r100%').runs).toEqual([{ text: '100%', style: green }])
  // A line cleared and left empty stays empty.
  expect(parseLine('\u001b[32m10%\r\u001b[2K')).toEqual({ runs: [], style: green })
})

it('gives the same lines however a progress update is cut', () => {
  const text = '\u001b[1;32m10%\r50%\u001b[22m\r100%\r\nstill\u001b[0m\rplain\nend\n'
  const whole = terminalTail()
  appendTerminal(whole, text)
  expect(whole.lines.map((runs) => runs.map((r) => r.text))).toEqual([['100%'], ['plain'], ['end']])
  for (let cut = 1; cut < text.length; cut++) {
    const tail = terminalTail()
    appendTerminal(tail, text.slice(0, cut))
    appendTerminal(tail, text.slice(cut))
    expect(tail).toEqual(whole)
  }
})

it('keeps the last lines of a tail, counting what went, the style from before them kept', () => {
  const tail = terminalTail()
  appendTerminal(tail, '\u001b[34m' + Array.from({ length: 13 }, (_, i) => `${i}\n`).join('') + 'pend', 10)
  expect(tail.dropped).toBe(3)
  expect(tail.lines.map((runs) => runs[0]!.text)).toEqual(['3', '4', '5', '6', '7', '8', '9', '10', '11', '12'])
  expect(tail).toMatchObject({ pending: 'pend', style: { fg: 'var(--superego-terminal-blue)' } })
})
