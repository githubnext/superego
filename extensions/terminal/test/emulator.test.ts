// @vitest-environment happy-dom
// Each terminal's emulator is its own: one made after another was freed (a pane drawn for another thread, as the one
// before goes) starts blank, not with the freed one's screen, and takes writes after one freed holding a grapheme cluster.
import { expect, it } from 'vitest'
import type { GhosttyTerminal } from 'ghostty-web'
import { ownEmulator } from '../src/emulator.ts'

const rows = (term: GhosttyTerminal) => Array.from({ length: term.rows }, (_, y) =>
  (term.getLine(y) ?? []).map((cell) => cell.codepoint ? String.fromCodePoint(cell.codepoint) : ' ').join('').trimEnd())

it("starts a terminal blank after another one's freed, not with its screen", async () => {
  const before = (await ownEmulator()).createTerminal(40, 6)
  for (let i = 0; i < 8; i++) before.write(`powershell line ${i} ${'x'.repeat(20)}\r\n`)
  expect(rows(before).join('\n')).toContain('powershell line')
  before.free()

  const after = (await ownEmulator()).createTerminal(40, 6)
  expect(rows(after).every((row) => row === '')).toBe(true)
  after.write('bash$ \r\n')
  expect(rows(after)).toEqual(['bash$', '', '', '', '', ''])
})

it('takes writes after a terminal that held a grapheme cluster was freed', async () => {
  const before = (await ownEmulator()).createTerminal(40, 6)
  before.write('👋🏽 hello\r\n')
  before.free()

  const after = (await ownEmulator()).createTerminal(40, 6)
  after.write('still here\r\n')
  expect(rows(after)[0]).toBe('still here')
})
