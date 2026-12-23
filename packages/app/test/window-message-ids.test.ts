// @vitest-environment happy-dom
// Which message it is (renderer/message-ids.ts): one whose answer was lost comes back to the box, and sent again
// unchanged is the same one, after a reload too, its files with it; changed, or after it arrived, another.
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Attachment } from '@superegotools/protocol'
import { arrived, cameBack, FILES_KEPT, leftOver, resetMessageIds, sending } from '../src/renderer/message-ids.ts'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { $, asked, box, home, inFarm } from './away-fakes.ts'

let ui: TestWindow | undefined
beforeEach(() => { localStorage.clear(); resetMessageIds() })
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })
const file = (size = 4): Attachment => ({ name: 'a.png', mimeType: 'image/png', data: 'A'.repeat(size) })

it('keeps a message its id until it arrives, over a failure and a reload; a changed one is another', () => {
  const draft = { text: 'Fix it', files: [file()] }
  const id = sending('t', ['Fix it', draft.files], draft)
  // On its way from this page: nothing left over. The page gone, it's the next one's to put back.
  expect(leftOver('t')).toBeUndefined()
  resetMessageIds()
  expect(leftOver('t')).toEqual(draft)
  expect(leftOver('t')).toBeUndefined()
  expect(sending('t', ['Fix it', draft.files], draft)).toBe(id)
  cameBack('t')
  resetMessageIds()
  // In the box already, as it failed: only its id is kept.
  expect(leftOver('t')).toBeUndefined()
  expect(sending('t', ['Fix it', draft.files])).toBe(id)
  expect(sending('t', ['Fix it now', draft.files])).not.toBe(id)
  arrived('t')
  expect(sending('t', ['Fix it', draft.files])).not.toBe(id)
})

it('keeps the words and the id of one whose files are too large to', () => {
  const draft = { text: 'Look', files: [file(FILES_KEPT + 1)] }
  const id = sending('t', ['Look', draft.files], draft)
  resetMessageIds()
  expect(leftOver('t')).toEqual({ text: 'Look', files: [] })
  expect(sending('t', ['Look', draft.files])).toBe(id)
})

it('sends the same message again when its answer was lost, and puts back one the window went with', async () => {
  let lost = true
  const here = home({ threads: [inFarm('1', 'One'), inFarm('2', 'Two')], methods: { 'thread.send': () => { if (lost) { lost = false; throw new Error('The link dropped') } return { submission: 's' } } } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await ui.type('.dock .composer textarea', 'Fix it')
  await ui.key('enter')
  await ui.until(() => Boolean($('.composer__error')), 'why it failed')
  expect(box().value).toBe('Fix it')
  await ui.key('enter')
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'sent again')
  const [first, second] = asked(here.calls, 'thread.send')
  expect(second.requestId).toBe(first.requestId)
  await ui.type('.dock .composer textarea', 'Fix it')
  await ui.key('enter')
  await ui.until(() => asked(here.calls, 'thread.send').length === 3, 'another')
  expect(asked(here.calls, 'thread.send')[2].requestId).not.toBe(first.requestId)

  // A page gone with one on its way: in the box as the thread's shown again, its file too, and the same one.
  const files = [file()]
  const id = sending('thread.local.2', ['And this', files], { text: 'And this', files })
  resetMessageIds()
  await ui.select({ thread: '2' })
  await ui.until(() => box().value === 'And this', 'what was on its way')
  expect($('.dock .attachment__name')?.textContent).toBe('a.png')
  await ui.key('enter')
  await ui.until(() => asked(here.calls, 'thread.send').length === 4, 'sent')
  expect(asked(here.calls, 'thread.send')[3]).toMatchObject({ thread: '2', text: 'And this', attachments: files, requestId: id })
})
