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

it('keeps the last lines of a tail, counting what went, the style from before them kept', () => {
  const tail = terminalTail()
  appendTerminal(tail, '\u001b[34m' + Array.from({ length: 13 }, (_, i) => `${i}\n`).join('') + 'pend', 10)
  expect(tail.dropped).toBe(3)
  expect(tail.lines.map((runs) => runs[0]!.text)).toEqual(['3', '4', '5', '6', '7', '8', '9', '10', '11', '12'])
  expect(tail).toMatchObject({ pending: 'pend', style: { fg: 'var(--superego-terminal-blue)' } })
})
