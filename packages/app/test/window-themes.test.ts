// @vitest-environment happy-dom
// Themes in the window drawn whole (superego/testing's mountUi): a theme picked is stored and applied to the root at once
// as the window's whole look (its own colours, code's, the terminal's), Increase contrast moves them apart, a theme
// imported from a file is listed, chosen and removed, and one an extension brings is offered under its name.
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { mountUi, testDaemon, type MountOptions, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const css = (variable: string) => document.documentElement.style.getPropertyValue(variable)
const picker = () => $('[data-key="app.theme"] select') as HTMLSelectElement | null
const pick = (id: string) => {
  const select = picker()!
  select.value = id
  select.dispatchEvent(new Event('change', { bubbles: true }))
}
const offered = () => [...picker()?.options ?? []].map((o) => `${(o.parentElement as HTMLOptGroupElement).label ?? ''}/${o.textContent}`)

let daemon: TestDaemon
let ui: TestWindow
const open = async (extensions: MountOptions['extensions'] = []) => {
  daemon = await testDaemon({ model: 'echo' })
  ui = await mountUi({ window: true, machines: [daemon], extensions })
  $('.app__settings')!.click()
  await ui.until(() => Boolean($$('.settings__nav [role="tab"]').length), 'Settings')
  $$('.settings__nav [role="tab"]').find((t) => t.textContent === 'Appearance')!.click()
  await ui.until(() => Boolean(picker()), 'the theme picker')
}
afterEach(async () => { await ui.unmount(); await daemon.close() })

it('picks a theme: stored, and applied to the whole window at once, its light and its dark', async () => {
  await open()
  expect(picker()!.value).toBe('superego')
  expect(css('--superego-bg')).toBe('')
  expect(offered()).toEqual(['/Superego', '/GitHub', '/Catppuccin', '/Rosé Pine', '/Zenbones'])
  expect($('[data-key="app.accent"]')).toBe(null) // the accent is the theme's

  pick('catppuccin')
  await ui.until(() => css('--superego-bg') === 'light-dark(#eff1f5, #1e1e2e)', 'Catppuccin’s grounds')
  expect(css('--superego-accent')).toMatch(/^light-dark\(#8839ef, #[0-9a-f]{6}\)$/)
  expect(css('--superego-syntax-keyword')).toMatch(/^light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)$/)
  expect(css('--superego-terminal-red')).toBe('light-dark(#d20f39, #f38ba8)')
  expect(css('--superego-terminal-bg')).toBe('') // the terminal on the window's ground

  pick('superego')
  await ui.until(() => css('--superego-bg') === '' && css('--superego-syntax-keyword') === '' && css('--superego-terminal-red') === '', 'Superego’s own again')
})

it('increases contrast, at once, and back', async () => {
  await open()
  const more = () => $('[data-key="app.theme.contrast"] [role="switch"]')
  await ui.until(() => Boolean(more()), 'the Increase contrast switch')
  expect(css('--superego-muted')).toBe('')
  more()!.click()
  await ui.until(() => /^light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)$/.test(css('--superego-muted')), 'secondary text at more contrast')
  expect(css('--superego-bg')).toBe('')
  more()!.click()
  await ui.until(() => css('--superego-muted') === '', 'Superego’s own again')
})

it('imports a theme from a file: listed, chosen for its appearance, and removed again', async () => {
  await open()
  const theme = { name: 'Paper Ink', type: 'light', colors: { 'editor.background': '#fbfaf5' }, tokenColors: [{ scope: 'keyword', settings: { foreground: '#7a3e9d' } }] }
  const input = $('.theme-tools input[type=file]') as HTMLInputElement
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([JSON.stringify(theme)], 'paper.json')] })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await ui.until(() => picker()!.value === 'paper-ink', 'the imported theme chosen')
  expect(offered()).toContain('Imported/Paper Ink (light)')
  await ui.until(() => css('--superego-bg').startsWith('light-dark(#fbfaf5, '), 'its ground applied, Superego’s in the dark')
  expect($$('.theme-tools .setting').map((row) => row.textContent)).toEqual(['Paper InkImported, lightRemove'])

  $$('.theme-tools button').find((b) => b.textContent === 'Remove')!.click()
  await ui.until(() => picker()!.value === 'superego' && !offered().includes('Imported/Paper Ink (light)'), 'removed, and Superego’s chosen again')
  expect(css('--superego-bg')).toBe('')

  // One that doesn't read says why.
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hello'], 'notes.txt')] })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await ui.until(() => Boolean($('.theme-tools .setting__error')?.textContent?.startsWith('notes.txt: Not a theme this reads')), 'the error shown')
})

it('offers a theme an extension brings, under the extension’s name, and refuses one that doesn’t read', async () => {
  const brought = defineUiExtension({
    name: 'moonlit', title: 'Moonlit',
    setup(superego) {
      superego.theme({ id: 'moonlit.night', name: 'Moonlit Night', appearance: 'dark', syntax: { keyword: '#ff79c6' }, terminal: { bg: '#21222c' } })
      expect(() => superego.theme({ id: 'night', name: 'Night', appearance: 'dark' })).toThrow('must name its themes "moonlit.<name>"')
      expect(() => superego.theme({ id: 'moonlit.bad', name: 'Bad', appearance: 'dark', syntax: { keyword: 'pink' } })).toThrow('syntax.keyword: "pink" isn\'t a colour')
    },
  })
  await open([brought])
  expect(offered()).toContain('Moonlit/Moonlit Night (dark)')
  pick('moonlit.night')
  await ui.until(() => css('--superego-bg').endsWith(', #21222c)') && css('--superego-syntax-keyword').endsWith(', #ff79c6)'), 'the extension’s theme applied')
})
