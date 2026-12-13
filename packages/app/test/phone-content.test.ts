// Regression coverage for mobile conversation content and secondary surface styles (app.css, ui/styles.css):
// narrow/touch rules stay scoped so desktop aesthetics are untouched, while phone views keep readable diffs,
// non-overlapping code tools, inset-grouped Settings cards, and finger-sized touch targets.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const appCss = readFileSync(resolve(import.meta.dirname, '../src/renderer/app.css'), 'utf8')
const uiCss = readFileSync(resolve(import.meta.dirname, '../../ui/src/styles.css'), 'utf8')
const githubCss = readFileSync(resolve(import.meta.dirname, '../../../extensions/github/src/styles.css'), 'utf8')

describe('mobile conversation content and secondary surface rules', () => {
  it('keeps closed disclosure chevrons visible and code tools clear of code under hover: none', () => {
    expect(appCss).toMatch(/@media \(hover: none\) \{[^}]*details:not\(\[open\]\) > \.row \.row__chevron \{ opacity: \.6; \}/)
    expect(appCss).toMatch(/@media \(hover: none\) \{[\s\S]*?\.md__tool \{ opacity: 1; width: 32px; height: 32px; \}[\s\S]*?\.md__code:has\(\.md__tools\) > pre \{ padding-top: 42px; \}/)
  })

  it('tightens narrow nested step indentation, inline diff gutters, and drops asymmetric scrollbar-gutter for phone widths', () => {
    expect(appCss).toContain('.app.is-narrow .thread__scroll { scroll-padding-top: var(--phone-top); scrollbar-gutter: auto; }')
    expect(appCss).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.app\.is-narrow \.thread__scroll::-webkit-scrollbar \{ display: none; \}/)
    expect(appCss).toContain('.app.is-narrow .run__steps { margin-left: 12px; }')
    expect(appCss).toContain('.app.is-narrow .run__steps > .step > :is(.step__output, .step__diff) { margin-left: -12px; }')
    expect(appCss).toContain('.app.is-narrow .step__diff .diff__num { width: 2.1em; }')
    expect(appCss).toContain('.app.is-narrow .step__diff .diff__sign { width: 1.3em; }')
  })

  it('gives narrow coarse-pointer disclosure rows, options, All threads chips and pane headers touch-sized targets', () => {
    expect(appCss).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.app\.is-narrow \.transcript \.row \{ min-height: 36px;/)
    expect(appCss).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.app\.is-narrow \.step__more \{ min-height: 40px;/)
    expect(appCss).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.app\.is-narrow \.ask-option \{ min-height: 44px;/)
    expect(appCss).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.app\.is-narrow \.panes__tab \{ min-height: 44px;/)
    expect(appCss).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.app\.is-narrow \.pane-header__button \{ min-height: 32px; height: 32px;/)
    expect(appCss).toContain('.superego-dialog--sheet.all-threads .navigator__chip { height: 36px;')
    expect(appCss).toMatch(/@media \(max-width: 599px\) and \(pointer: coarse\) \{[\s\S]*?\.model-picker__item \{ min-height: 44px;/)
  })

  it('stacks wide/described Settings rows and cards Appearance theme tools and Shortcuts keymap groups on phones', () => {
    expect(appCss).toContain('.settings--list .setting:has(.step-slider, .setting__buttons, .color-field, .setting__secret),')
    expect(appCss).toContain('.settings--list .setting:has(.settings__note):has(.superego-select, .model-picker__button, .superego-font-picker__button, .superego-field)')
    expect(appCss).toContain('.settings--list .step-slider { width: 100%; }')
    expect(appCss).toContain('.settings--list .theme-tools { margin-top: 12px; border-radius: var(--phone-card-radius); background: var(--phone-cell); overflow: hidden; }')
    expect(appCss).toContain('.settings--list .keymap__group > .settings-card { display: flex; flex-direction: column; border-radius: var(--phone-card-radius); background: var(--phone-cell); overflow: hidden; }')
    expect(appCss).toContain('.settings--list .keymap__row > span.keymap__reset { display: none; }')
  })

  it('sizes narrow dialog viewports and backdrops to --superego-viewport-height for iOS standalone PWAs', () => {
    expect(appCss).toContain('.superego-dialog__viewport { position: fixed; inset: 0 0 auto; height: var(--superego-viewport-height, 100%); z-index: 51; }')
    expect(appCss).toContain('.superego-dialog__backdrop { inset: 0 0 auto; height: var(--superego-viewport-height, 100%);')
    expect(uiCss).toContain('.superego-dialog__backdrop { position: fixed; inset: 0 0 auto; height: var(--superego-viewport-height, 100%);')
    expect(uiCss).toContain('.superego-alert__backdrop { position: fixed; inset: 0 0 auto; height: var(--superego-viewport-height, 100%);')
    expect(uiCss).toContain('.superego-action-sheet__backdrop { position: fixed; inset: 0 0 auto; height: var(--superego-viewport-height, 100%);')
  })

  it('tightens iOS standalone top bar and drawer clearance to 12px on notched/Dynamic Island phones', () => {
    expect(appCss).toContain(':root[data-ios-standalone] .app.is-narrow { --phone-top-extra: clamp(0px, env(safe-area-inset-top) - 24px, 12px); }')
    expect(appCss).toContain('.app { --phone-top-extra: 0px; --mobilebar: calc(env(safe-area-inset-top) + var(--phone-top-extra) + 52px); --phone-strip: 0px; --phone-top: calc(var(--mobilebar) + var(--phone-strip)); }')
    expect(appCss).toContain('.app__drawer > .app__sidebar { width: 86%; padding: calc(env(safe-area-inset-top) + var(--phone-top-extra)) 12px 0 max(12px, env(safe-area-inset-left)); background: var(--superego-ground); }')
  })

  it('caps model and font picker popovers within the viewport', () => {
    expect(appCss).toContain('.model-picker__popover { width: 340px; max-width: calc(100vw - 24px);')
    expect(uiCss).toContain('.superego-font-picker__popover { width: 300px; max-width: calc(100vw - 24px);')
  })

  it('wraps long GitHub PR and pane links inside the transcript instead of scrolling .thread__scroll sideways', () => {
    expect(githubCss).not.toMatch(/\.github-link\s*\{[^}]*white-space:\s*nowrap/)
    expect(appCss).toContain('.thread__scroll { flex: 1; overflow-x: hidden; overflow-y: auto; scrollbar-gutter: stable; }')
    expect(appCss).toContain('.md a.md__pane-ref { display: inline-flex; align-items: baseline; gap: .25em; max-width: 100%;')
    expect(appCss).toContain('.md__pane-ref__text { min-width: 0; }')
    expect(appCss).toContain('.md__table { overflow-x: auto; }')
    expect(appCss).toMatch(/\.md pre \{[^}]*overflow-x: auto;/)
  })
})
