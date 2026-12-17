// @vitest-environment happy-dom
// Cmd/Ctrl+B (bold) and Cmd/Ctrl+I (italic) in Markdown editors: wrapping, unwrapping, empty pairs, nested bold+italic,
// and precedence over app-level Mod-i while the Markdown editor has focus (without breaking Mod-i elsewhere).
import { afterEach, describe, expect, it } from 'vitest'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { defineAction, defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { markdownFormattingKeymap, toggleBold, toggleItalic } from '../src/renderer/markdown-commands.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

/** Create an EditorView with Markdown support from a string using `|` for cursor or `[` and `]` for selection. */
function editor(spec: string, { readOnly = false } = {}) {
  let doc = ''
  let anchor = 0
  let head = 0
  if (spec.includes('|')) {
    const at = spec.indexOf('|')
    doc = spec.slice(0, at) + spec.slice(at + 1)
    anchor = head = at
  } else if (spec.includes('[') && spec.includes(']')) {
    const start = spec.indexOf('[')
    const end = spec.indexOf(']')
    doc = spec.slice(0, start) + spec.slice(start + 1, end) + spec.slice(end + 1)
    anchor = start
    head = end - 1
  } else {
    doc = spec
  }
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.range(anchor, head),
      extensions: [
        markdown({ base: markdownLanguage }),
        keymap.of(markdownFormattingKeymap),
        ...(readOnly ? [EditorState.readOnly.of(true)] : []),
      ],
    }),
  })
  return view
}

/** Format an EditorView's doc and selection back into the `|` / `[…]` notation. */
function snap(view: EditorView): string {
  const doc = view.state.doc.toString()
  const { from, to } = view.state.selection.main
  if (from === to) return `${doc.slice(0, from)}|${doc.slice(from)}`
  return `${doc.slice(0, from)}[${doc.slice(from, to)}]${doc.slice(to)}`
}

describe('toggleBold and toggleItalic', () => {
  it('wraps and unwraps a selection with ** and *', () => {
    const view = editor('say [hello] world')
    expect(toggleBold(view)).toBe(true)
    expect(snap(view)).toBe('say **[hello]** world')
    expect(toggleBold(view)).toBe(true)
    expect(snap(view)).toBe('say [hello] world')

    expect(toggleItalic(view)).toBe(true)
    expect(snap(view)).toBe('say *[hello]* world')
    expect(toggleItalic(view)).toBe(true)
    expect(snap(view)).toBe('say [hello] world')
    view.destroy()
  })

  it('unwraps when the selection includes the markers, including underscore variants', () => {
    const cases: [string, typeof toggleBold, string][] = [
      ['say [**hello**] world', toggleBold, 'say [hello] world'],
      ['say [__hello__] world', toggleBold, 'say [hello] world'],
      ['say __[hello]__ world', toggleBold, 'say [hello] world'],
      ['say [*hello*] world', toggleItalic, 'say [hello] world'],
      ['say [_hello_] world', toggleItalic, 'say [hello] world'],
      ['say _[hello]_ world', toggleItalic, 'say [hello] world'],
    ]
    for (const [before, cmd, after] of cases) {
      const view = editor(before)
      expect(cmd(view)).toBe(true)
      expect(snap(view)).toBe(after)
      view.destroy()
    }
  })

  it('nests and unnests bold and italic cleanly', () => {
    const view = editor('[hello]')
    toggleBold(view)
    expect(snap(view)).toBe('**[hello]**')
    toggleItalic(view)
    expect(snap(view)).toBe('***[hello]***')
    toggleBold(view)
    expect(snap(view)).toBe('*[hello]*')
    toggleItalic(view)
    expect(snap(view)).toBe('[hello]')
    view.destroy()

    // Full selection including all three stars on each side.
    const full = editor('[***hello***]')
    toggleBold(full)
    expect(snap(full)).toBe('[*hello*]')
    full.destroy()

    const fullItalic = editor('[***hello***]')
    toggleItalic(fullItalic)
    expect(snap(fullItalic)).toBe('[**hello**]')
    fullItalic.destroy()
  })

  it('inserts markers around an empty cursor and toggles empty pairs off', () => {
    const view = editor('hi |there')
    toggleBold(view)
    expect(snap(view)).toBe('hi **|**there')
    // Pressing italic inside empty bold adds italic markers rather than stripping bold.
    toggleItalic(view)
    expect(snap(view)).toBe('hi ***|***there')
    toggleItalic(view)
    expect(snap(view)).toBe('hi **|**there')
    toggleBold(view)
    expect(snap(view)).toBe('hi |there')

    toggleItalic(view)
    expect(snap(view)).toBe('hi *|*there')
    toggleItalic(view)
    expect(snap(view)).toBe('hi |there')
    view.destroy()
  })

  it('toggles off when the cursor is inside an existing pair, but inserts outside its edge', () => {
    const insideBold = editor('say **hel|lo** world')
    toggleBold(insideBold)
    expect(snap(insideBold)).toBe('say hel|lo world')
    insideBold.destroy()

    const insideItalic = editor('say *hel|lo* world')
    toggleItalic(insideItalic)
    expect(snap(insideItalic)).toBe('say hel|lo world')
    insideItalic.destroy()

    const insideBoth = editor('say ***hel|lo*** world')
    toggleBold(insideBoth)
    expect(snap(insideBoth)).toBe('say *hel|lo* world')
    toggleItalic(insideBoth)
    expect(snap(insideBoth)).toBe('say hel|lo world')
    insideBoth.destroy()

    const outsideEdge = editor('**hello**|')
    toggleBold(outsideEdge)
    expect(snap(outsideEdge)).toBe('**hello****|**')
    outsideEdge.destroy()
  })

  it('does nothing when the editor is read-only', () => {
    const view = editor('[hello]', { readOnly: true })
    expect(toggleBold(view)).toBe(false)
    expect(toggleItalic(view)).toBe(false)
    expect(snap(view)).toBe('[hello]')
    view.destroy()
  })
})

describe('editor pane precedence over app shortcuts', () => {
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  let ui: TestWindow | undefined

  afterEach(async () => {
    await ui?.unmount()
    ui = undefined
    localStorage.clear()
  })

  function mountEditor(path: string, initial: string) {
    let detailsToggled = 0
    const machine = fakeMachine({
      threads: [
        testThread({ id: 't1', title: 'one', cwd: '/work', panes: [{ id: 'e1', kind: 'editor', params: { path } }] }),
      ],
      methods: {
        'file.read': () => ({ content: initial }),
        'file.watch': () => ({ sub: 'w1', content: initial }),
        'file.write': () => null,
        'pane.focus': () => null,
        'thread.watch': () => new Promise(() => {}),
        'image.read': () => { throw new Error('no image') },
      },
    })
    const threads = defineUiExtension({
      name: 'threads',
      version: '1.0.0',
      setup(superego) {
        superego.action(defineAction({
          id: 'threads.details',
          title: 'Toggle thread details',
          keys: 'mod+i',
          run: () => { detailsToggled++ },
        }))
      },
    })
    return mountUi({
      window: true,
      extensions: [threads],
      machines: [machine],
      select: { thread: 't1' },
    }).then(async (mounted) => {
      ui = mounted
      await ui.until(() => Boolean($('[data-column="e1"] .cm-content')?.textContent?.includes(initial)), 'file loaded')
      const view = EditorView.findFromDOM($('[data-column="e1"] .cm-editor')!)!
      return { view, detailsToggled: () => detailsToggled }
    })
  }

  it('lets Cmd/Ctrl+B and Cmd/Ctrl+I win in a focused Markdown editor without firing Mod-i app actions', async () => {
    const { view, detailsToggled } = await mountEditor('notes.md', 'hello')
    // happy-dom fires `selectionchange` synchronously inside `Selection.setBaseAndExtent`, re-entering
    // CodeMirror's `EditorView.update` while an update is in progress (real browsers queue it asynchronously).
    const guardSelectionChange = (event: Event) => {
      if ((view as unknown as { updateState: number }).updateState !== 0) event.stopImmediatePropagation()
    }
    document.addEventListener('selectionchange', guardSelectionChange, true)
    try {
      view.focus()
      view.dispatch({ selection: EditorSelection.range(0, 5) })

      await ui!.key('mod+b')
      expect(view.state.doc.toString()).toBe('**hello**')

      await ui!.key('mod+i')
      expect(view.state.doc.toString()).toBe('***hello***')
      expect(detailsToggled()).toBe(0)

      // Unfocus the editor: Mod-i still triggers the app action.
      view.contentDOM.blur()
      ;(document.body as HTMLElement).focus()
      await ui!.key('mod+i')
      expect(detailsToggled()).toBe(1)
    } finally {
      document.removeEventListener('selectionchange', guardSelectionChange, true)
    }
  })

  it('leaves Mod-i to the app shortcut in non-Markdown files', async () => {
    const { view, detailsToggled } = await mountEditor('app.ts', 'const x = 1')
    view.focus()
    view.dispatch({ selection: EditorSelection.range(0, 5) })

    await ui!.key('mod+i')
    expect(view.state.doc.toString()).toBe('const x = 1')
    expect(detailsToggled()).toBe(1)

    await ui!.key('mod+b')
    expect(view.state.doc.toString()).toBe('const x = 1')
  })
})
