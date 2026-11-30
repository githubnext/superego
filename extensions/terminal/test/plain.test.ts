// What a terminal printed, as the agent reads it: plain lines, the last ones, within a size.
import { expect, it } from 'vitest'
import { lastLines } from '../src/plain.ts'

it('strips escapes, keeps a redrawn line as last drawn, and takes the last lines that fit', () => {
  const printed = '\x1b]0;title\x07$ ls\r\n\x1b[1;32mbin\x1b[0m  src\r\n10%\r50%\r100%\r\n\r\n'
  expect(lastLines(printed, 100, 1000)).toEqual({ text: '$ ls\nbin  src\n100%', lines: 3, cut: false })
  expect(lastLines(printed, 2, 1000)).toEqual({ text: 'bin  src\n100%', lines: 2, cut: false })
  expect(lastLines(printed, 100, 10)).toEqual({ text: '100%', lines: 1, cut: true })
  expect(lastLines('', 100, 1000)).toEqual({ text: '', lines: 0, cut: false })
})
