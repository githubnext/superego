// @vitest-environment happy-dom
// Which message it is (renderer/message-ids.ts): one whose answer was lost comes back to the box, and sent again
// unchanged is the same one, after a reload too, its files with it; changed, or after it arrived, another.
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Attachment } from '@superegotools/protocol'
import { begin, cameBack, FILES_KEPT, leftOver, moveAttempts, movedTo, resetMessageIds, settle } from '../src/renderer/message-ids.ts'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { $, asked, box, home, inFarm } from './away-fakes.ts'

let ui: TestWindow | undefined
beforeEach(() => { localStorage.clear(); resetMessageIds() })
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })
const file = (size = 4): Attachment => ({ name: 'a.png', mimeType: 'image/png', data: 'A'.repeat(size) })

const send = (text: string, files: Attachment[] = [], again: 'back' | 'any' = 'back') => begin('t', [text, files], { ask: { at: text }, draft: { text, files }, again })

it('keeps a message its id until its answer comes, over a failure and a reload; a changed one is another', async () => {
  const { id } = send('Fix it', [file()])
  // On its way from this page: nothing left over. The page gone, it's the next one's to put back.
  expect(await leftOver('t')).toBeUndefined()
  resetMessageIds()
  expect(await leftOver('t')).toEqual({ text: 'Fix it', files: [file()] })
  expect(await leftOver('t')).toBeUndefined()
  expect(send('Fix it', [file()])).toMatchObject({ id, repeated: true })
  cameBack(id)
  resetMessageIds()
  // In the box already, as it failed: only its id is kept, and how it was asked for.
  expect(await leftOver('t')).toBeUndefined()
  expect(begin('t', ['Fix it', [file()]], { ask: { at: 'now' }, draft: { text: 'Fix it', files: [file()] }, again: 'back' })).toEqual({ id, ask: { at: 'Fix it' }, repeated: true })
  settle(id)
  expect(send('Fix it', [file()]).id).not.toBe(id)
})

it('keeps each on its way its own, and lets go of what came back once something else is sent', async () => {
  const [one, two, three] = [send('continue').id, send('continue').id, send('stop').id]
  expect(new Set([one, two, three]).size).toBe(3)
  settle(one)
  cameBack(two)
  expect(send('else').id).not.toBe(two)
  expect(send('continue').id).not.toBe(two)
  resetMessageIds()
  expect((await leftOver('t'))?.text).toBe('stop\n\nelse\n\ncontinue')
})

it('carries what’s on its way over to where its thread went', async () => {
  const { id } = send('Fix it')
  moveAttempts('t', 'u', { machine: 'vm', thread: '12' })
  expect(movedTo('t')).toEqual({ machine: 'vm', thread: '12' })
  cameBack(id)
  expect(begin('u', ['Fix it', []], { ask: {}, draft: { text: 'Fix it', files: [] }, again: 'back' }).id).toBe(id)
})

it('keeps the words and the id of one whose files are too large to, and says which', async () => {
  const large = [file(FILES_KEPT + 1)]
  const { id } = send('Look', large)
  resetMessageIds()
  expect(await leftOver('t')).toEqual({ text: 'Look', files: [], lost: ['a.png'] })
  expect(send('Look', large).id).toBe(id)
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
  const { id } = begin('thread.local.2', ['And this', files], { ask: {}, draft: { text: 'And this', files }, again: 'back' })
  resetMessageIds()
  await ui.select({ thread: '2' })
  await ui.until(() => box().value === 'And this', 'what was on its way')
  expect($('.dock .attachment__name')?.textContent).toBe('a.png')
  await ui.key('enter')
  await ui.until(() => asked(here.calls, 'thread.send').length === 4, 'sent')
  expect(asked(here.calls, 'thread.send')[3]).toMatchObject({ thread: '2', text: 'And this', attachments: files, requestId: id })
})
