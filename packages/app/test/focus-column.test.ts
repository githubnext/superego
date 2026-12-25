// @vitest-environment happy-dom
// A pane opened from the window takes the focus once it's drawn: when the thread's list says it's there, which can come
// long after the answer to opening it. A key or a click meanwhile, or another column asked for, lets it go. A column
// holding the focus itself passes it on to what its pane marks `data-focus` once that's drawn.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { askFocus, focusColumn, passFocusOn } from '../src/renderer/focus.ts'

const frames = (n: number) => new Promise<void>((resolve) => {
  const step = (left: number) => left ? requestAnimationFrame(() => step(left - 1)) : resolve()
  step(n)
})
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
const draw = (id: string) => {
  const column = document.createElement('div')
  column.dataset.column = id
  column.tabIndex = -1
  document.querySelector('.app__main')!.append(column)
  return column
}

beforeEach(() => { document.body.innerHTML = '<div class="app__main"><div data-column="thread" tabindex="-1"></div></div>' })
afterEach(() => { focusColumn('none') })

it('focuses a column drawn long after it was asked for', async () => {
  focusColumn('late')
  await frames(40)
  const column = draw('late')
  await settled()
  expect(document.activeElement).toBe(column)
})

it('focuses one already drawn', async () => {
  const column = draw('here')
  focusColumn('here')
  await frames(1)
  expect(document.activeElement).toBe(column)
})

it('lets it go when a key is pressed meanwhile, or another column is asked for', async () => {
  focusColumn('late')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
  draw('late')
  await settled()
  expect(document.activeElement).toBe(document.body)

  focusColumn('first')
  focusColumn('thread')
  await frames(1)
  draw('first')
  await settled()
  expect(document.activeElement).toBe(document.querySelector('[data-column="thread"]'))
})

it('leaves the focus where the user went while the machine was still answering', async () => {
  const thread = document.querySelector('[data-column="thread"]')
  const menu = document.body.appendChild(Object.assign(document.createElement('button'), { textContent: 'Changes' }))
  // Pressed with the mouse, with a key, or by what clicks without a pointer (a screen reader).
  for (const went of [new Event('pointerdown'), new KeyboardEvent('keydown', { key: 'Down' }), new MouseEvent('click', { detail: 0 })]) {
    const focus = askFocus()
    window.dispatchEvent(went)
    menu.focus()
    focus(undefined)
    await frames(2)
    expect(document.activeElement, went.type).toBe(menu)
  }
  // The click that ends the press it was asked with isn't going elsewhere.
  const focus = askFocus()
  window.dispatchEvent(new MouseEvent('click', { detail: 1 }))
  focus(undefined)
  await frames(2)
  expect(document.activeElement).toBe(thread)
})

it("passes a pane's focus on to what it marks data-focus, drawn after the column took it; not once the focus has left", async () => {
  const column = draw('board')
  const stop = passFocusOn(column)
  column.focus()
  // Loading: nothing marked yet, the column keeps it.
  column.append(Object.assign(document.createElement('p'), { textContent: 'Loading…' }))
  await settled()
  expect(document.activeElement).toBe(column)
  const board = Object.assign(document.createElement('div'), { tabIndex: 0 })
  board.dataset.focus = ''
  column.append(board)
  await settled()
  expect(document.activeElement).toBe(board)

  // Gone elsewhere meanwhile: what's drawn later doesn't take it back.
  column.focus()
  const thread = document.querySelector<HTMLElement>('[data-column="thread"]')!
  board.remove()
  await settled()
  thread.focus()
  column.append(board)
  await settled()
  expect(document.activeElement).toBe(thread)
  stop()
})

it("keeps the focus a column took with what it'd pass it on to drawn already: held there on purpose", async () => {
  const column = draw('terminal')
  const screen = Object.assign(document.createElement('div'), { tabIndex: -1 })
  screen.dataset.focus = ''
  column.append(screen)
  const stop = passFocusOn(column)
  // A terminal letting go of the keyboard: its column takes it, and its header says how to go back in.
  column.focus()
  column.append(Object.assign(document.createElement('p'), { textContent: '↩ to type' }))
  await settled()
  expect(document.activeElement).toBe(column)
  stop()
})
