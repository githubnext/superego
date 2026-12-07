// Antigravity's tool calls as the transcript has them: Superego's own names where they're the same tools, their
// results' text, and an edit's diff as Superego's edit tool reports it.
import { describe, expect, it } from 'vitest'
import { lineDiff, resultDetails, resultText, toolCall } from '../src/messages.ts'

describe('toolCall', () => {
  it("names a command, a read, an edit and a new file as Superego's own tools", () => {
    expect(toolCall({ toolCallId: '1', name: 'run_command', kind: 'execute', args: { CommandLine: 'cat notes.txt', WaitMsBeforeAsync: 5000 } }))
      .toEqual({ name: 'bash', arguments: { command: 'cat notes.txt' } })
    expect(toolCall({ toolCallId: '2', name: 'read_file', kind: 'read', args: { Path: '/w/a.ts' } })).toEqual({ name: 'read', arguments: { path: '/w/a.ts' } })
    expect(toolCall({ toolCallId: '3', name: 'edit_file', kind: 'edit', args: { Path: '/w/a.ts', Target: 'a', Replacement: 'b' } })).toEqual({ name: 'edit', arguments: { path: '/w/a.ts' } })
    expect(toolCall({ toolCallId: '4', name: 'write_to_file', kind: 'edit', args: { TargetFile: '/w/new.ts', CodeContent: 'x\n' } })).toEqual({ name: 'write', arguments: { path: '/w/new.ts', content: 'x\n' } })
    // A file made by an edit (no old text), its path where it says.
    expect(toolCall({ toolCallId: '5', name: 'edit_file', kind: 'edit', locations: [{ path: '/w/b.ts' }], content: [{ type: 'diff', path: '/w/b.ts', oldText: null, newText: 'new\n' }] }))
      .toEqual({ name: 'write', arguments: { path: '/w/b.ts', content: 'new\n' } })
  })

  it("keeps Antigravity's own name and input for the rest", () => {
    expect(toolCall({ toolCallId: '6', name: 'search_web', kind: 'fetch', rawInput: { query: 'acp' } })).toEqual({ name: 'search_web', arguments: { query: 'acp' } })
  })
})

describe('results', () => {
  it("are the call's content, else its raw output", () => {
    expect(resultText({ toolCallId: '1', content: [{ type: 'content', content: { type: 'text', text: 'a' } }, { type: 'content', content: { type: 'text', text: 'b' } }] })).toBe('a\nb')
    expect(resultText({ toolCallId: '1', rawOutput: 'raw' })).toBe('raw')
    expect(resultText({ toolCallId: '1', rawOutput: { output: 'out', exit_code: 0 } })).toBe('out')
    expect(resultText({ toolCallId: '1', rawOutput: {} })).toBe('')
  })

  it("give an edit its diff, numbered as Superego's edit tool numbers it", () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].join('\n') + '\n'
    const after = before.replace('b\n', 'B\n').replace('k\n', 'k\nk2\n')
    expect(lineDiff(before, after).split('\n')).toEqual([
      '  1 a', '- 2 b', '+ 2 B', '  3 c', '  4 d', '  5 e', '  6 f', '    ...', '  8 h', '  9 i', ' 10 j', ' 11 k', '+12 k2', ' 12 l',
    ])
    expect(resultDetails({ toolCallId: '1', content: [{ type: 'diff', path: 'x', oldText: 'one\n', newText: 'two\n' }] })).toEqual({ diff: '-1 one\n+1 two' })
    expect(resultDetails({ toolCallId: '1', content: [{ type: 'diff', path: 'x', oldText: null, newText: 'two\n' }] })).toBeUndefined()
  })
})
