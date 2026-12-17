// @vitest-environment happy-dom
// Scroll position kept per pane: restored across thread switches, remounts, and window reloads (localStorage),
// for code files, Markdown (live and rendered), and other scrollable panes using usePaneScroll.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement as h } from 'react'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { flushPaneScroll, getPaneScroll, resetPaneScroll, setPaneScroll, usePaneScroll } from '../src/renderer/pane-scroll.ts'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

/** Make `el` behave like a real scrollable box in happy-dom (clamping scrollTop to scrollHeight - clientHeight). */
function mockScrollable(el: HTMLElement, height: number, content: number) {
  let top = el.scrollTop
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => height })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => content })
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set(value: number) { top = Math.max(0, Math.min(value, Math.max(0, content - height))) },
  })
}

const longLines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n')

/** A custom scrollable pane using usePaneScroll directly (models folder/text panes). */
const notes = defineUiExtension({
  name: 'scroll-notes',
  setup(superego) {
    superego.pane('scroll.notes', {
      title: 'Notes',
      component: () => {
        const ref = usePaneScroll<HTMLDivElement>()
        return h('div', { className: 'scroll-notes', ref }, h('p', null, longLines(40, 'note')))
      },
    })
  },
})

let daemon: TestDaemon
let ui: TestWindow | undefined

beforeEach(async () => {
  localStorage.clear()
  resetPaneScroll()
  daemon = await testDaemon({ model: 'echo' })
})

afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await daemon.close()
  localStorage.clear()
  resetPaneScroll()
})

describe('pane-scroll store', () => {
  it('persists positions to localStorage and removes zeroed entries', () => {
    setPaneScroll('local/t1/p1', 420.4)
    expect(getPaneScroll('local/t1/p1')).toBe(420)
    flushPaneScroll()
    expect(JSON.parse(localStorage.getItem('superego.pane.scroll') ?? '{}')).toEqual({ 'local/t1/p1': 420 })

    // Simulate reload: drop in-memory cache and read back from localStorage.
    resetPaneScroll()
    expect(getPaneScroll('local/t1/p1')).toBe(420)

    // Scrolling back to top removes the entry.
    setPaneScroll('local/t1/p1', 0)
    flushPaneScroll()
    expect(getPaneScroll('local/t1/p1')).toBeUndefined()
    expect(localStorage.getItem('superego.pane.scroll')).toBeNull()
  })
})

describe('pane scroll restoration', () => {
  it('restores a code editor pane across thread switches and window reloads', async () => {
    const t1 = await daemon.thread(undefined, { title: 'one' })
    const t2 = await daemon.thread(undefined, { title: 'two' })
    writeFileSync(join(t1.cwd, 'main.ts'), longLines(120, 'export const line ='))
    await daemon.dispatch('pane.open', { thread: t1.id, kind: 'editor', params: { path: 'main.ts' } })

    ui = await mountUi({ window: true, machines: [daemon], select: { thread: t1.id } })
    await ui.until(() => Boolean($('.file-editor__scroll .cm-editor')), 'code editor mounted')
    const scroller = $('.file-editor__scroll')!
    scroller.scrollTop = 340
    scroller.dispatchEvent(new Event('scroll'))

    // Switch to another thread and back: pane unmounts and remounts.
    await ui.dispatch('thread.select', { machine: 'local', thread: t2.id })
    await ui.until(() => !$('.file-editor__scroll'), 'editor unmounted on other thread')
    await ui.dispatch('thread.select', { machine: 'local', thread: t1.id })
    await ui.until(() => Boolean($('.file-editor__scroll .cm-editor')), 'code editor remounted')
    await ui.until(() => $('.file-editor__scroll')!.scrollTop === 340, 'scroll restored after thread switch')

    // Simulate a window reload: unmount UI, keep localStorage snapshot, wipe in-memory cache, mount fresh UI.
    await ui.unmount()
    ui = undefined
    const persisted = localStorage.getItem('superego.pane.scroll')
    expect(persisted).toContain('340')
    ui = await mountUi({ window: true, machines: [daemon], select: { thread: t2.id } })
    localStorage.setItem('superego.pane.scroll', persisted!)
    resetPaneScroll()
    await ui.dispatch('thread.select', { machine: 'local', thread: t1.id })
    await ui.until(() => Boolean($('.file-editor__scroll .cm-editor')), 'code editor mounted after reload')
    await ui.until(() => $('.file-editor__scroll')!.scrollTop === 340, 'scroll restored after reload')
  })

  it('restores a Markdown editor in rendered mode without clobbering to 0 on mount', async () => {
    const t1 = await daemon.thread(undefined, { title: 'md-one' })
    const t2 = await daemon.thread(undefined, { title: 'md-two' })
    writeFileSync(join(t1.cwd, 'README.md'), `# Title\n\n${longLines(80, 'Paragraph line')}`)
    await daemon.dispatch('pane.open', { thread: t1.id, kind: 'editor', params: { path: 'README.md' } })

    ui = await mountUi({ window: true, machines: [daemon], select: { thread: t1.id } })
    await ui.until(() => Boolean($('.file-editor__mode')), 'markdown editor mounted')
    // Switch to Rendered mode.
    const renderedBtn = [...document.querySelectorAll<HTMLButtonElement>('.file-editor__mode button')].find((b) => b.textContent === 'Rendered')!
    renderedBtn.click()
    await ui.until(() => Boolean($('.file-editor__rendered')), 'rendered markdown mounted')
    const scroller = $('.file-editor__scroll')!
    mockScrollable(scroller, 300, 2000)
    scroller.scrollTop = 520
    scroller.dispatchEvent(new Event('scroll'))

    // Switch away and come back.
    await ui.dispatch('thread.select', { machine: 'local', thread: t2.id })
    await ui.until(() => !$('.file-editor__rendered'), 'markdown unmounted')
    await ui.dispatch('thread.select', { machine: 'local', thread: t1.id })
    await ui.until(() => Boolean($('.file-editor__rendered')), 'markdown remounted')
    await ui.until(() => $('.file-editor__scroll')!.scrollTop === 520, 'rendered markdown scroll restored')
    // Wait a couple of animation frames to verify the rendered-mode effect doesn't reset scroll to 0.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect($('.file-editor__scroll')!.scrollTop).toBe(520)
  })

  it('restores a scrollable pane using usePaneScroll across remounts and reloads', async () => {
    const t1 = await daemon.thread(undefined, { title: 'notes-one' })
    const t2 = await daemon.thread(undefined, { title: 'notes-two' })
    await daemon.dispatch('pane.open', { thread: t1.id, kind: 'scroll.notes' })

    ui = await mountUi({ window: true, extensions: [notes], machines: [daemon], select: { thread: t1.id } })
    await ui.until(() => Boolean($('.scroll-notes')), 'notes pane mounted')
    const scroller = $('.scroll-notes')!
    scroller.scrollTop = 275
    scroller.dispatchEvent(new Event('scroll'))

    // Switch threads and come back.
    await ui.dispatch('thread.select', { machine: 'local', thread: t2.id })
    await ui.until(() => !$('.scroll-notes'), 'notes pane unmounted')
    await ui.dispatch('thread.select', { machine: 'local', thread: t1.id })
    await ui.until(() => Boolean($('.scroll-notes')), 'notes pane remounted')
    await ui.until(() => $('.scroll-notes')!.scrollTop === 275, 'notes scroll restored after thread switch')

    // Reload window.
    await ui.unmount()
    ui = undefined
    const persisted = localStorage.getItem('superego.pane.scroll')
    expect(persisted).toContain('275')
    ui = await mountUi({ window: true, extensions: [notes], machines: [daemon], select: { thread: t2.id } })
    localStorage.setItem('superego.pane.scroll', persisted!)
    resetPaneScroll()
    await ui.dispatch('thread.select', { machine: 'local', thread: t1.id })
    await ui.until(() => Boolean($('.scroll-notes')), 'notes pane mounted after reload')
    await ui.until(() => $('.scroll-notes')!.scrollTop === 275, 'notes scroll restored after reload')
  })
})
