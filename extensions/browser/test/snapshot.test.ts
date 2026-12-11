// The page as the agent reads it: the accessibility tree pruned to what a person would name, with refs on what can be
// acted on; cut to its cap with a way to read the rest; and what changed between two reads.
import { describe, expect, it } from 'vitest'
import { attributesOf, secretField } from '@superegotools/protocol'
import { diffLines, refsOf, renderTree, treeOf, type AXNode } from '../src/snapshot.ts'
import { keyPress } from '../src/keys.ts'

let next = 0
/** A node and its children, as DevTools gives them (flat, by id). */
function node(role: string, name = '', options: { backend?: number; ignored?: boolean; props?: Record<string, unknown>; value?: string } = {}, ...children: AXNode[][]): AXNode[] {
  const id = String(++next)
  const kids = children.map((c) => c[0]!)
  for (const kid of kids) kid.parentId = id
  return [{
    nodeId: id, role: { value: role }, name: { value: name }, ...(options.ignored ? { ignored: true } : {}),
    ...(options.backend !== undefined ? { backendDOMNodeId: options.backend } : {}),
    ...(options.value !== undefined ? { value: { value: options.value } } : {}),
    properties: Object.entries(options.props ?? {}).map(([n, value]) => ({ name: n, value: { value } })),
    childIds: kids.map((k) => k.nodeId),
  }, ...children.flat()]
}
const text = (value: string) => node('StaticText', value, {}, node('InlineTextBox', value))

const page = (heading = 'Sign in') => node('RootWebArea', 'Ledger', { backend: 1 },
  node('heading', heading, { backend: 2, props: { level: 1 } }, text(heading)),
  node('generic', '', { backend: 3 },
    node('textbox', 'Email', { backend: 4, props: { focusable: true }, value: 'mikkel@brnbw.com' }),
    node('textbox', 'Password', { backend: 5, props: { focusable: true }, value: '•••••••' }),
    node('button', 'Continue', { backend: 6, props: { focusable: true } }, text('Continue'))),
  node('none', '', { ignored: true }, node('link', 'Forgot password?', { backend: 7, props: { focusable: true, url: 'http://localhost:5173/reset' } }, text('Forgot password?'))),
  node('paragraph', '', { backend: 8 }, text('By signing in'), text('you agree.')))

describe('treeOf', () => {
  it('keeps what a person would name, refs on what can be acted on or is named, text folded in', () => {
    const lines = treeOf(page(), { url: 'http://localhost:5173/login' })
    expect(renderTree(lines)).toBe([
      '- heading "Sign in" [level=1] [ref=e2]',
      '- textbox "Email" [ref=e4] value="mikkel@brnbw.com"',
      '- textbox "Password" [ref=e5] value="•••••••"',
      '- button "Continue" [ref=e6]',
      '- link "Forgot password?" [ref=e7] → /reset',
      '- paragraph "By signing in you agree."',
    ].join('\n'))
    expect([...refsOf(lines)]).toEqual(['e2', 'e4', 'e5', 'e6', 'e7'])
  })

  it('reads under a ref alone', () => {
    const nodes = node('RootWebArea', '', { backend: 1 }, node('list', 'Rows', { backend: 2 }, node('listitem', '', { backend: 3 }, node('link', 'One', { backend: 4 }))), node('button', 'Elsewhere', { backend: 5 }))
    expect(renderTree(treeOf(nodes, { root: 'e2' }))).toBe('- list "Rows" [ref=e2]\n  - listitem\n    - link "One" [ref=e4]')
  })

  it('cuts a long page at a depth, each part cut saying how to read it', () => {
    const rows = Array.from({ length: 300 }, (_, i) => node('row', `Row ${i}`, { backend: 100 + i }, node('cell', `Payee ${i}`, { backend: 1000 + i }), node('cell', `${i}.00`, { backend: 2000 + i })))
    const nodes = node('RootWebArea', '', { backend: 1 }, node('heading', 'Transactions', { backend: 2 }), node('table', 'November', { backend: 3 }, ...rows))
    const text = renderTree(treeOf(nodes), 2_000)
    expect(text.length).toBeLessThanOrEqual(2_000)
    expect(text).toContain('- heading "Transactions" [ref=e2]')
    expect(text).toMatch(/more/)
  })
})

describe('diffLines', () => {
  it('says the lines added and removed, not those that only got a new ref', () => {
    const before = treeOf(page('Sign in'))
    const after = treeOf(page('Welcome back').map((n) => n.backendDOMNodeId === 6 ? { ...n, backendDOMNodeId: 60 } : n))
    expect(diffLines(before, after)).toBe('+ heading "Welcome back" [level=1] [ref=e2]\n- heading "Sign in" [level=1] [ref=e2]')
    expect(diffLines(before, treeOf(page('Sign in')))).toBe('')
  })

  it('stays within its cap, saying how many more', () => {
    const many = (prefix: string) => node('RootWebArea', '', {}, ...Array.from({ length: 200 }, (_, i) => node('button', `${prefix} ${i}`, { backend: i + 10 })))
    const said = diffLines(treeOf(many('Old')), treeOf(many('New')), 500)
    expect(said.length).toBeLessThan(600)
    expect(said).toMatch(/… and \d+ more changes/)
  })
})

describe('fields the agent never types in', () => {
  it('knows a password, a one-time code and a card number', () => {
    expect(secretField(attributesOf(['type', 'password']))).toBe(true)
    expect(secretField(attributesOf(['autocomplete', 'one-time-code']))).toBe(true)
    expect(secretField(attributesOf(['autocomplete', 'cc-number', 'type', 'text']))).toBe(true)
    expect(secretField(attributesOf(['type', 'email', 'autocomplete', 'email']))).toBe(false)
    expect(secretField(attributesOf(['name', 'card_cvc']))).toBe(true)
    expect(secretField(attributesOf(['id', 'otp']))).toBe(true)
    expect(secretField(attributesOf(['name', 'cardholder']))).toBe(false)
  })
})

describe('keyPress', () => {
  it('names keys as the page sees them, with a Mac editing command for ⌘A', () => {
    expect(keyPress('Enter')).toMatchObject({ key: 'Enter', keyCode: 13, text: '\r', modifiers: 0 })
    expect(keyPress('Meta+A')).toMatchObject({ key: 'a', code: 'KeyA', modifiers: 4, commands: ['selectAll'] })
    expect(keyPress('Meta+Shift+Z')).toMatchObject({ commands: ['redo'] })
    expect(keyPress('Meta+A', false)).not.toHaveProperty('commands')
    // The clipboard is the user's: no key that copies, cuts or pastes, on any platform.
    for (const combo of ['Meta+V', 'Meta+C', 'Meta+X', 'Control+V', 'Ctrl+C', 'Meta+Shift+Alt+V', 'Shift+Delete']) {
      expect(keyPress(combo), combo).toEqual({ error: expect.stringContaining("the clipboard is the user's") })
      expect(keyPress(combo, false), combo).toEqual({ error: expect.stringContaining("the clipboard is the user's") })
    }
    expect(keyPress('v')).toMatchObject({ key: 'v', text: 'v' })
    expect(keyPress('Shift+Tab')).toMatchObject({ key: 'Tab', modifiers: 8 })
    expect(keyPress('a')).toMatchObject({ key: 'a', text: 'a' })
    expect(keyPress('Hyper+X')).toEqual({ error: expect.stringContaining('modifier') })
    expect(keyPress('Banana')).toEqual({ error: expect.stringContaining("isn't a key") })
  })
})
