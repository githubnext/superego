// A pane's page's dialogs: one shown at a time, in order; answered once; a prompt's text only for a prompt said yes to;
// all answered no as the page goes, so it never waits for ever.
import { expect, it } from 'vitest'
import { createPageDialogs } from '../src/main/page-dialogs.ts'
import type { PageDialogAnswer } from '../src/shared/bridge.ts'

it('shows one at a time, in order, and answers each once', () => {
  let changes = 0
  const dialogs = createPageDialogs({ changed: () => { changes++ } })
  const replies: [string, PageDialogAnswer][] = []
  const a = dialogs.open({ type: 'confirm', message: 'Delete?', origin: 'http://localhost:5173' }, 'http://localhost:5173/', (r) => replies.push(['a', r]))
  const b = dialogs.open({ type: 'prompt', message: 'Name?', value: 'x', origin: 'https://other.example' }, 'https://other.example/frame', (r) => replies.push(['b', r]))
  expect(changes).toBe(1)
  expect(dialogs.first()).toEqual({ dialog: a, url: 'http://localhost:5173/' })
  expect(dialogs.answer(b.id, { accept: true, value: 'Ledger' })).toBe(true)
  // The one behind answered: the first still shows.
  expect(changes).toBe(1)
  expect(dialogs.answer(a.id, { accept: true, value: 'ignored' })).toBe(true)
  expect(dialogs.answer(a.id, { accept: false })).toBe(false)
  expect(replies).toEqual([['b', { accept: true, value: 'Ledger' }], ['a', { accept: true }]])
  expect(dialogs.first()).toBeUndefined()
  expect(changes).toBe(2)
})

it('answers everything no as the page goes', () => {
  const dialogs = createPageDialogs({ changed: () => {} })
  const replies: PageDialogAnswer[] = []
  dialogs.open({ type: 'alert', message: 'x'.repeat(10_000), origin: 'http://localhost:5173' }, 'http://localhost:5173/', (r) => replies.push(r))
  expect(dialogs.first()!.dialog.message).toHaveLength(5_000)
  dialogs.open({ type: 'beforeunload', message: 'Stay?', origin: 'http://localhost:5173' }, 'http://localhost:5173/', (r) => replies.push(r))
  expect(dialogs.has('beforeunload')).toBe(true)
  dialogs.clear()
  expect(replies).toEqual([{ accept: false }, { accept: false }])
  expect(dialogs.first()).toBeUndefined()
})
