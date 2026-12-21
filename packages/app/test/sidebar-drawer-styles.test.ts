// @vitest-environment happy-dom
// Regression coverage for sidebar/styles.css and sidebar/swipe.css in the phone drawer:
// 1. In the web bundle served to phones, sidebar/styles.css can be emitted before @superegotools/ui/styles.css.
//    Sidebar list-item overrides (.psb-row, .psb-other, .psb-inactive__head, .psb-pinned__head, .psb-foot__head)
//    must beat .superego-list-item regardless of stylesheet order so project rows never collapse to 28px and overflow
//    their selected pill, and thread/section rows keep --psb-line (36px in .app__drawer).
// 2. Drawer touch targets and horizontal swipe actions fit inside the 36px thread row without vertical clipping.
// 3. A project's lines sit a step in for each level of its tree, on the desktop as in the drawer, each by its own step.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const uiCss = readFileSync(path.join(ROOT, 'ui/src/styles.css'), 'utf8')
const sidebarCss = readFileSync(path.join(ROOT, 'app/src/renderer/sidebar/styles.css'), 'utf8')
const swipeCss = readFileSync(path.join(ROOT, 'app/src/renderer/sidebar/swipe.css'), 'utf8')

afterEach(() => { document.head.innerHTML = ''; document.body.innerHTML = '' })

function mountStyles(order: 'sidebar-first' | 'ui-first') {
  const sheets = order === 'sidebar-first' ? [sidebarCss, swipeCss, uiCss] : [uiCss, sidebarCss, swipeCss]
  for (const css of sheets) {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
  }
}

function mountDrawerDom() {
  document.body.innerHTML = `
    <div class="app__drawer">
      <div class="app__sidebar">
        <div class="psb is-ready">
          <div class="psb__head">
            <span class="psb__title">Projects</span>
            <span class="psb__actions"><button class="superego-icon-button" type="button"></button></span>
          </div>
          <div class="psb__body">
            <div class="psb__problem"><button class="superego-icon-button psb__problem-dismiss" type="button"></button></div>
            <div class="psb-focus"><button class="superego-icon-button psb-focus__leave" type="button"></button></div>
            <ul class="superego-list">
              <li class="superego-list-item psb-pinned__head"></li>
              <li class="superego-list-item is-selected psb-row">
                <span class="superego-list-item__leading"></span>
                <span class="superego-list-item__body"><button class="psb-caret" type="button"></button></span>
              </li>
              <li class="superego-list-item psb-other threads-swipe">
                <span class="threads-swipe__actions threads-swipe__actions--trailing">
                  <button class="threads-swipe__action threads-swipe__action--archive" type="button"></button>
                </span>
              </li>
              <li class="superego-list-item psb-inactive__head"></li>
              <li class="superego-list-item psb-foot__head"></li>
            </ul>
            <div class="psb-empty"><ul class="superego-list"><li class="superego-list-item psb-folder"></li></ul></div>
          </div>
          <div class="psb-foot">
            <ul class="superego-list psb-foot__rows">
              <li class="superego-list-item psb-row psb-superego"></li>
              <li class="superego-list-item psb-settings"><button class="superego-icon-button psb-commands" type="button"></button></li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  `
}

describe('sidebar drawer CSS cascade and touch targets', () => {
  for (const order of ['sidebar-first', 'ui-first'] as const) {
    it(`keeps project and thread row layout intact when loaded ${order}`, () => {
      mountStyles(order)
      mountDrawerDom()

      const row = getComputedStyle(document.querySelector('.psb-row')!)
      expect(row.height).toBe('auto')
      expect(row.alignItems).toBe('flex-start')
      expect(row.paddingTop).toBe('6px')
      expect(row.paddingLeft).toBe('5px')

      const footRow = getComputedStyle(document.querySelector('.psb-superego')!)
      expect(footRow.height).toBe('auto')
      expect(footRow.alignItems).toBe('flex-start')

      for (const sel of ['.psb-other', '.psb-pinned__head', '.psb-inactive__head', '.psb-foot__head', '.psb-folder']) {
        expect(getComputedStyle(document.querySelector(sel)!).height, sel).toBe('36px')
      }
    })
  }

  it('sizes drawer touch targets and lays out swipe actions horizontally to fit 36px rows', () => {
    mountStyles('sidebar-first')
    mountDrawerDom()

    expect(getComputedStyle(document.querySelector('.psb__actions .superego-icon-button')!).height).toBe('34px')
    expect(getComputedStyle(document.querySelector('.psb-caret')!).height).toBe('28px')
    expect(getComputedStyle(document.querySelector('.psb-focus')!).minHeight).toBe('36px')
    expect(getComputedStyle(document.querySelector('.psb-focus__leave')!).height).toBe('30px')
    expect(getComputedStyle(document.querySelector('.psb__problem-dismiss')!).height).toBe('30px')
    expect(getComputedStyle(document.querySelector('.psb-settings')!).height).toBe('36px')
    expect(getComputedStyle(document.querySelector('.psb-commands')!).height).toBe('34px')
    expect(getComputedStyle(document.querySelector('.threads-swipe__action')!).flexDirection).toBe('row')
  })

  for (const [where, drawer, step, gap] of [['the desktop sidebar', false, '16px', '2px'], ["a phone's drawer", true, '18px', '0px']] as const) {
    it(`steps a project's lines in by their tree level in ${where}, their gaps`, () => {
      mountStyles('ui-first')
      const tree = `<div class="psb"><div class="psb__body">
          <section class="psb-project"><ul class="superego-list">
            <li class="superego-list-item psb-other" style="--psb-level: 1"></li>
            <li class="superego-list-item psb-other" style="--psb-level: 2"></li>
          </ul></section>
        </div></div>`
      document.body.innerHTML = drawer ? `<div class="app__drawer"><div class="app__sidebar">${tree}</div></div>` : `<div class="app__sidebar">${tree}</div>`
      const [one, two] = [...document.querySelectorAll('.psb-other')].map((li) => getComputedStyle(li))
      expect(one!.marginLeft).toBe('0px')
      expect(one!.position).toBe('relative')
      // happy-dom leaves calc() unresolved: the project's icon, a step in for each level, back to the glyph's left edge.
      expect([one!.paddingLeft, two!.paddingLeft]).toEqual([`calc(14px + 1 * ${step} - 6px)`, `calc(14px + 2 * ${step} - 6px)`])
      expect(getComputedStyle(document.querySelector('.psb-project > .superego-list')!).gap).toBe(gap)
    })
  }
})
