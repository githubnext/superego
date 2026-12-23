// @vitest-environment happy-dom
// Scroll position kept per pane: restored across thread switches, remounts, and window reloads (localStorage), for
// scrollable panes using usePaneScroll. An editor pane keeps its place as a line now (pane-resume.tsx): its old pixel
// scroll is taken over once, then where the machine kept it is gone back to, by its text when the file changed.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement as h } from 'react'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { flushPaneScroll, getPaneScroll, resetPaneScroll, setPaneScroll, usePaneScroll } from '../src/renderer/pane-scroll.ts'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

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
  it("brings an editor pane's old pixel scroll over once, then comes back to the line kept by the machine, found by its text", async () => {
    const t1 = await daemon.thread(undefined, { title: 'one' })
    const t2 = await daemon.thread(undefined, { title: 'two' })
    const file = join(t1.cwd, 'main.ts')
    writeFileSync(file, longLines(120, 'export const line ='))
    const pane = await daemon.dispatch<{ id: string }>('pane.open', { thread: t1.id, kind: 'editor', params: { path: 'main.ts' } })

    // Kept by a window before as pixels (pane.scroll): taken once, as it first shows, then gone.
    const legacy = `local/${t1.id}/${pane.id}/main.ts`
    ui = await mountUi({ window: true, machines: [daemon], select: { thread: t2.id } })
    localStorage.setItem('superego.pane.scroll', JSON.stringify({ [legacy]: 340 }))
    resetPaneScroll()
    await ui.dispatch('thread.select', { machine: 'local', thread: t1.id })
    await ui.until(() => Boolean($('.file-editor__scroll .cm-editor')), 'code editor mounted')
    await ui.until(() => $('.file-editor__scroll')!.scrollTop === 340, 'its pixels taken once')
    flushPaneScroll()
    expect(getPaneScroll(legacy)).toBeUndefined()
    await ui.unmount()
    ui = undefined

    // Another device left it at line 60; the file changed since (two lines in above it): back at its text, said so.
    await daemon.call('pane.checkpoint', { thread: t1.id, pane: pane.id, anchor: { v: 1, path: 'main.ts', line: 60, text: 'export const line = 60' }, view: 'phone', seq: 1 })
    writeFileSync(file, `// one\n// two\n${longLines(120, 'export const line =')}`)
    ui = await mountUi({ window: true, machines: [daemon], select: { thread: t1.id } })
    await ui.until(() => Boolean($('.file-editor__scroll .cm-editor')), 'code editor mounted again')
    await ui.until(() => $('.file-editor .pane-moved')?.textContent?.includes('back at line 62 (it was 60)') === true, 'said where it came back')
    expect($('.file-editor__scroll')!.scrollTop).toBeGreaterThan(0)
    // The pixels aren't taken again: they went with the first look.
    expect($('.file-editor__scroll')!.scrollTop).not.toBe(340)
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
