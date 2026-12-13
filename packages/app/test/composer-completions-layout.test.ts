// @vitest-environment happy-dom
// Regression coverage for composer completion menu available-space sizing and stacking on mobile & desktop:
// keeps @ / $ / / completion lists clear of fixed phone header/tabs and above the on-screen keyboard as the
// viewport resizes or the composer grows (attachments, multiline text), without regressing desktop 50vh sizing.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { availableCompletionsHeight } from '../src/renderer/composer-box.tsx'

const appCss = readFileSync(resolve(import.meta.dirname, '../src/renderer/app.css'), 'utf8')

const rect = (top: number, bottom: number, width = 402): DOMRect =>
  ({ top, bottom, left: 0, right: width, width, height: Math.max(0, bottom - top), x: 0, y: top, toJSON: () => ({}) }) as DOMRect

const mockRect = (el: Element, top: number, bottom: number) => {
  el.getBoundingClientRect = () => rect(top, bottom)
}

afterEach(() => {
  document.body.innerHTML = ''
  document.documentElement.style.removeProperty('--superego-viewport-height')
})

describe('availableCompletionsHeight', () => {
  it('caps upward completions below fixed phone header + tabs on 402x874 with keyboard (489px) and attachment', () => {
    document.documentElement.style.setProperty('--superego-viewport-height', '489px')
    document.body.innerHTML = `
      <div class="app is-narrow">
        <header class="app__mobilebar"></header>
        <div class="strip strip--narrow"></div>
        <div class="app__main">
          <div class="thread">
            <div class="composer-box dock">
              <div class="dock__row">
                <div class="dock__box">
                  <div class="completions" style="bottom: calc(100% + 8px)"></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `
    mockRect(document.querySelector('.app__mobilebar')!, 0, 114)
    mockRect(document.querySelector('.strip--narrow')!, 114, 158)
    mockRect(document.querySelector('.thread')!, 0, 489)
    const box = document.querySelector<HTMLElement>('.dock__box')!
    const menu = document.querySelector<HTMLElement>('.completions')!
    mockRect(box, 391, 485)

    // 391 (box top) - 8 (menu gap) - (158 (tabs bottom) + 8 (edge gap)) = 217
    expect(availableCompletionsHeight(box, menu)).toBe(217)

    // Multiline text grows the composer upward (box top 347): available space shrinks accordingly.
    mockRect(box, 347, 485)
    expect(availableCompletionsHeight(box, menu)).toBe(173)

    // Without tabs (.strip--narrow removed), only .app__mobilebar (114px) bounds the top.
    document.querySelector('.strip--narrow')!.remove()
    expect(availableCompletionsHeight(box, menu)).toBe(217)
  })

  it('tracks compact phone (375x667) keyboard and mid-open viewport resizes, clamping to 0 when space runs out', () => {
    document.documentElement.style.setProperty('--superego-viewport-height', '377px')
    document.body.innerHTML = `
      <div class="app is-narrow">
        <header class="app__mobilebar"></header>
        <div class="strip strip--narrow"></div>
        <div class="thread"><div class="dock__box"><div class="completions" style="bottom: calc(100% + 8px)"></div></div></div>
      </div>
    `
    mockRect(document.querySelector('.app__mobilebar')!, 0, 72)
    mockRect(document.querySelector('.strip--narrow')!, 72, 116)
    mockRect(document.querySelector('.thread')!, 0, 377)
    const box = document.querySelector<HTMLElement>('.dock__box')!
    const menu = document.querySelector<HTMLElement>('.completions')!
    mockRect(box, 279, 373)
    expect(availableCompletionsHeight(box, menu)).toBe(147)

    // Resized shorter (330px visible, box top 232)
    document.documentElement.style.setProperty('--superego-viewport-height', '330px')
    mockRect(document.querySelector('.thread')!, 0, 330)
    mockRect(box, 232, 326)
    expect(availableCompletionsHeight(box, menu)).toBe(100)

    // Extreme squeeze: never negative
    mockRect(box, 120, 326)
    expect(availableCompletionsHeight(box, menu)).toBe(0)
  })

  it('measures thread container top on desktop without narrowing tall screens below 50vh', () => {
    document.body.innerHTML = `
      <div class="app">
        <div class="thread"><div class="dock__box"><div class="completions" style="bottom: calc(100% + 8px)"></div></div></div>
      </div>
    `
    mockRect(document.querySelector('.thread')!, 42, 900)
    const box = document.querySelector<HTMLElement>('.dock__box')!
    const menu = document.querySelector<HTMLElement>('.completions')!
    mockRect(box, 800, 880)
    expect(availableCompletionsHeight(box, menu)).toBe(742)
  })

  it('measures downward completions inside a dialog using --completions-direction even when computed bottom is resolved pixels', () => {
    document.documentElement.style.setProperty('--superego-viewport-height', '489px')
    document.body.innerHTML = `
      <div class="superego-dialog">
        <div class="superego-dialog__body">
          <div class="dock__box"><div class="completions" style="--completions-direction: down; top: calc(100% + 8px); bottom: -180px"></div></div>
        </div>
      </div>
    `
    mockRect(document.querySelector('.superego-dialog__body')!, 120, 480)
    const box = document.querySelector<HTMLElement>('.dock__box')!
    const menu = document.querySelector<HTMLElement>('.completions')!
    mockRect(box, 150, 260)
    // min(489, 480) - 8 (edge) - (260 + 8 (gap)) = 204
    expect(availableCompletionsHeight(box, menu)).toBe(204)
  })
})

describe('composer completions CSS rules', () => {
  it('sets explicit --completions-direction, caps max-height with --completions-max-height, isolates scroll, and opens upward on narrow draft', () => {
    expect(appCss).toContain('.completions { --completions-direction: up; position: absolute; z-index: 2; left: 0; right: 0; bottom: calc(100% + 8px); max-height: min(50vh, var(--completions-max-height, 50vh)); overflow: auto; overscroll-behavior: contain; scroll-padding-block: 4px;')
    expect(appCss).toContain('.new-thread__composer .completions { --completions-direction: down; top: calc(100% + 8px); bottom: auto; max-height: min(220px, var(--completions-max-height, 220px)); }')
    expect(appCss).toContain('.app.is-narrow .thread-draft__composer .completions { --completions-direction: up; top: auto; bottom: calc(100% + 8px); max-height: min(50vh, var(--completions-max-height, 50vh)); }')
  })
})
