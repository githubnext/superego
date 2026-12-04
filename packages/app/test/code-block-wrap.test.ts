// @vitest-environment happy-dom
// A message's code block wraps its lines or scrolls them: text (plain, Markdown, no language) wraps and code scrolls
// unless the user turns it the other way, with a block's own toggle that flips it for every block of its kind (one of
// the app's settings). Copy all copies the code as written, wrapped or not.
import { createElement as h } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { APP, CODE_WRAP, TEXT_WRAP } from '../src/shared/app-settings.ts'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { isTextLanguage, Markdown } from '../src/renderer/Markdown.tsx'
import { watched } from '../src/renderer/client.ts'
import { mountUi, testThread, type Rendered, type TestWindow } from '../../sdk/src/testing.ts'

const copied = vi.hoisted(() => [] as string[])
vi.mock('../src/renderer/copy-text.ts', () => ({ copyText: async (text: string) => { copied.push(text) } }))

const ts = 'function a() {\n  return "a long line that runs past the edge of the block, as code’s lines do"\n}'
const text = '```ts\n' + ts + '\n```\n\n```\n- a note\n  indented\n```\n\n```markdown\n### Heading\n```\n'
const notes = defineUiExtension({
  name: 'notes',
  setup(superego) { superego.pane('notes.code', { title: 'Code', component: () => h(Markdown, { text }) }) },
})

let ui: TestWindow
let pane: Rendered
beforeEach(async () => {
  copied.length = 0
  ui = await mountUi({ extensions: [notes] })
  pane = await ui.render({ pane: { kind: 'notes.code' }, thread: testThread() })
  await ui.until(() => pane.container.querySelectorAll('.md__code').length === 3, 'the code blocks')
})
afterEach(async () => { await ui.unmount() })

const blocks = () => [...pane.container.querySelectorAll('.md__code')]
const wrapped = () => blocks().map((b) => b.querySelector('pre')!.classList.contains('is-wrapped'))
const toggle = (i: number) => blocks()[i]!.querySelector<HTMLButtonElement>('.md__wrap')!
/** One of the app's settings, as the window has it. */
const setting = (key: string) => watched<{ values: Record<string, unknown> }>(APP, 'settings.watch', {})?.values[key]

it('takes text as wrapping and code as not, by the language a block names', () => {
  for (const language of ['', 'text', 'txt', 'plaintext', 'markdown', 'MD']) expect(isTextLanguage(language)).toBe(true)
  for (const language of ['ts', 'sh', 'json', 'diff', 'python']) expect(isTextLanguage(language)).toBe(false)
  expect(wrapped()).toEqual([false, true, true])
  expect(blocks().map((_, i) => toggle(i).getAttribute('aria-pressed'))).toEqual(['false', 'true', 'true'])
  expect(toggle(0).title).toBe('Wrap lines')
})

it('flips the setting for its kind from a block, every block of that kind following', async () => {
  toggle(0).click()
  await ui.until(() => wrapped()[0] === true, 'the code wrapped')
  expect(wrapped()).toEqual([true, true, true])
  expect(toggle(0).getAttribute('aria-pressed')).toBe('true')
  expect(setting(CODE_WRAP)).toBe(true)

  // Text's own: turning one text block's off turns them all off, and leaves code as it is.
  toggle(2).click()
  await ui.until(() => wrapped()[1] === false, 'the text unwrapped')
  expect(wrapped()).toEqual([true, false, false])
  expect(setting(TEXT_WRAP)).toBe(false)
})

it('follows the settings as changed anywhere (Settings → Appearance, another window)', async () => {
  await ui.dispatch('app.settings.set', { key: TEXT_WRAP, value: false }, { machine: APP })
  await ui.dispatch('app.settings.set', { key: CODE_WRAP, value: true }, { machine: APP })
  await ui.until(() => wrapped().join() === 'true,false,false', 'the blocks the other way')
})

it('copies the code as written, wrapped or not', async () => {
  toggle(0).click()
  await ui.until(() => wrapped()[0] === true, 'the code wrapped')
  blocks()[0]!.querySelector<HTMLButtonElement>('.md__copy')!.click()
  await ui.until(() => copied.length === 1, 'copied')
  expect(copied).toEqual([ts])
})
