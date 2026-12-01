// A theme's whole look generated from its ground, accent, hues and code colours at a contrast (src/themes/derive.ts):
// WCAG's floors held across light and dark grounds, saturated ones, odd accents, loud and faint palettes and every
// contrast; contrast raising what it should; grounds out of range brought into it; and the colour reading under it all
// (src/themes/oklch.ts).
import { describe, expect, it } from 'vitest'
import { GENERATED_TOKENS, SYNTAX_ROLES, contrastOf, generateTheme, parseColour, toHex, type Appearance, type GeneratedTheme, type Palette } from '../src/themes/index.ts'

const LIGHT_GROUNDS = ['#ffffff', '#fafafa', '#fdf6e3', '#eff1f5', '#e1e2e7', '#f0edec', '#fbf1c7', '#ccd6ff', '#ffe0e0', '#d0d0d0', '#808080', '#ff0000', '#000000']
const DARK_GROUNDS = ['#1d1d1f', '#000000', '#0d1117', '#282c34', '#002b36', '#1e1e2e', '#191724', '#1c1917', '#202c80', '#3a0a0a', '#555555', '#00ff00', '#ffffff']
const ACCENTS = ['color(display-p3 0.155 0.319 0.654)', '#007aff', '#ffcc00', '#ffffff', '#000000', '#00ff88', '#ff2d55', 'oklch(0.9 0.3 140)', 'oklch(0.2 0.1 270)', '#8e8e93']
const CONTRASTS = [0, 0.25, 0.5, 0.75, 1]

/** Themes' hues and code colours: none (Superego's), loud, washed out, and all one grey. */
const PALETTES: { palette?: Palette; syntax?: Record<string, string> }[] = [
  {},
  { palette: { red: '#ff0000', green: '#00ff00', yellow: '#ffff00', blue: '#0000ff', magenta: '#ff00ff', cyan: '#00ffff' }, syntax: { keyword: '#ff00ff', string: '#ffff00', comment: '#00ffff' } },
  { palette: { red: '#f0d0d0', green: '#d0f0d0', yellow: '#f0f0d0', inserted: '#e0ffe0', deleted: '#ffe0e0' }, syntax: { comment: '#eeeeee', function: '#dddddd' } },
  { palette: { red: '#808080', blue: '#808080' }, syntax: Object.fromEntries(SYNTAX_ROLES.map((role) => [role, '#777777'])) },
]

/** Every case: each ground of each appearance, with each accent, at each contrast, with a palette of the four by turns. */
const cases = (['light', 'dark'] as Appearance[]).flatMap((appearance) =>
  (appearance === 'light' ? LIGHT_GROUNDS : DARK_GROUNDS).flatMap((bg) =>
    ACCENTS.flatMap((accent, a) => CONTRASTS.map((contrast) => ({ bg, accent, contrast, appearance, ...PALETTES[a % PALETTES.length] })))))

/** What's drawn on what: each colour, and the grounds it must read on. */
const TEXT_GROUNDS: readonly (keyof GeneratedTheme)[] = ['--superego-bg', '--superego-chrome', '--superego-sidebar-bg', '--superego-surface', '--superego-pane-tab', '--superego-raised', '--superego-field-bg', '--superego-bubble']
const FLOORS: [token: keyof GeneratedTheme, floor: number, on: readonly (keyof GeneratedTheme)[]][] = [
  ['--superego-text', 7, TEXT_GROUNDS],
  ['--superego-chrome-text', 7, ['--superego-chrome']],
  ['--superego-muted', 4.5, TEXT_GROUNDS],
  ['--superego-faint', 4.5, TEXT_GROUNDS],
  ['--superego-link', 4.5, TEXT_GROUNDS],
  ['--superego-field-edge', 3, ['--superego-bg', '--superego-field-bg', '--superego-raised', '--superego-chrome']],
  ['--superego-accent', 3, ['--superego-bg']],
  ['--superego-status-blocked', 3, ['--superego-bg']],
  ['--superego-status-error', 3, ['--superego-bg']],
  ['--superego-status-blocked-text', 4.5, TEXT_GROUNDS],
  ['--superego-status-error-text', 4.5, TEXT_GROUNDS],
  ['--superego-status-success', 4.5, TEXT_GROUNDS],
  ['--superego-diff-added', 4.5, TEXT_GROUNDS],
  ['--superego-diff-removed', 4.5, TEXT_GROUNDS],
  ['--superego-diff-added-text', 4.5, TEXT_GROUNDS],
  ['--superego-diff-removed-text', 4.5, TEXT_GROUNDS],
  ...SYNTAX_ROLES.map((role): [keyof GeneratedTheme, number, readonly (keyof GeneratedTheme)[]] => [`--superego-syntax-${role}`, 4.5, ['--superego-bg', '--superego-surface']]),
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): [keyof GeneratedTheme, number, readonly (keyof GeneratedTheme)[]] => [`--superego-machine-${n}` as keyof GeneratedTheme, 4.5, TEXT_GROUNDS]),
]

describe('the floors', () => {
  it(`hold for every colour on every ground it's drawn on, in ${cases.length} cases`, () => {
    const failures: string[] = []
    for (const options of cases) {
      const theme = generateTheme(options)
      for (const [token, floor, on] of FLOORS) {
        for (const ground of on) {
          const ratio = contrastOf(theme[token], theme[ground])
          if (ratio < floor) failures.push(`${token} on ${ground} ${ratio.toFixed(2)} < ${floor}: ${JSON.stringify(options)}`)
        }
      }
    }
    expect(failures.slice(0, 20)).toEqual([])
  }, 60_000)

  // A fill only shows by standing off what it's on: your messages on the sheet, and what's drawn on the window's ground
  // (the pane mat: its edge is the border in light, the line in dark) off the ground. In light the bubble once took the
  // sheet's white and vanished.
  it('keep fills and edges apart from what they’re on, light and dark', () => {
    const failures: string[] = []
    for (const options of cases) {
      const theme = generateTheme(options)
      const edge = options.appearance === 'light' ? '--superego-border' : '--superego-line'
      const pairs: [keyof GeneratedTheme, keyof GeneratedTheme, number][] = [['--superego-bubble', '--superego-bg', 1.04], [edge, '--superego-ground', 1.12]]
      for (const [token, ground, floor] of pairs) {
        const ratio = contrastOf(theme[token], theme[ground])
        if (ratio < floor) failures.push(`${token} on ${ground} ${ratio.toFixed(3)} < ${floor}: ${JSON.stringify(options)}`)
      }
    }
    expect(failures.slice(0, 20)).toEqual([])
  })

  it('give every token as hex, with alpha only for tints over what they’re on', () => {
    const tints = new Set(['--superego-selected', '--superego-hover', '--superego-fill', '--superego-code-chip',
      '--superego-diff-added-bg', '--superego-diff-removed-bg', '--superego-diff-edit-added-bg', '--superego-diff-edit-removed-bg',
      '--superego-diff-fence-added-bg', '--superego-diff-fence-removed-bg'])
    for (const options of cases.filter((_, i) => i % 7 === 0)) {
      const theme = generateTheme(options)
      expect(Object.keys(theme).sort()).toEqual([...GENERATED_TOKENS].sort())
      for (const token of GENERATED_TOKENS) expect(theme[token], token).toMatch(tints.has(token) ? /^#[0-9a-f]{8}$/ : /^#[0-9a-f]{6}$/)
    }
  })
})

describe('contrast', () => {
  const at = (contrast: number, appearance: Appearance = 'light') =>
    generateTheme({ bg: appearance === 'light' ? '#fdf6e3' : '#1e1e2e', accent: '#007aff', contrast, appearance })

  it('raises text, lines and the gaps between surfaces as it goes up', () => {
    for (const appearance of ['light', 'dark'] as Appearance[]) {
      const [low, mid, high] = [at(0, appearance), at(0.5, appearance), at(1, appearance)]
      for (const token of ['--superego-text', '--superego-muted', '--superego-faint', '--superego-border', '--superego-line', '--superego-field-edge', '--superego-chrome'] as const) {
        const ratios = [low, mid, high].map((t) => contrastOf(t[token], t['--superego-bg']))
        expect(ratios[0], `${appearance} ${token}`).toBeLessThanOrEqual(ratios[1]! + 0.01)
        expect(ratios[1], `${appearance} ${token}`).toBeLessThanOrEqual(ratios[2]! + 0.01)
      }
      expect(contrastOf(high['--superego-text'], high['--superego-bg'])).toBeGreaterThan(contrastOf(low['--superego-text'], low['--superego-bg']) + 3)
    }
  })

  it('keeps text above secondary text above tertiary', () => {
    for (const options of cases.filter((_, i) => i % 5 === 0)) {
      const theme = generateTheme(options)
      const on = (token: keyof GeneratedTheme) => contrastOf(theme[token], theme['--superego-bg'])
      expect(on('--superego-text'), JSON.stringify(options)).toBeGreaterThanOrEqual(on('--superego-muted') - 0.01)
      expect(on('--superego-muted'), JSON.stringify(options)).toBeGreaterThanOrEqual(on('--superego-faint') - 0.01)
    }
  })

  it('takes anything outside 0–1 as the nearest end, and nonsense as Superego’s', () => {
    const options = { bg: '#ffffff', accent: '#007aff', appearance: 'light' as const }
    expect(generateTheme({ ...options, contrast: 5 })).toEqual(generateTheme({ ...options, contrast: 1 }))
    expect(generateTheme({ ...options, contrast: -1 })).toEqual(generateTheme({ ...options, contrast: 0 }))
    expect(generateTheme({ ...options, contrast: NaN })).toEqual(generateTheme({ ...options, contrast: 0.5 }))
  })
})

describe('the ground', () => {
  it('is kept where it’s in range, and its hue tints the surfaces', () => {
    const theme = generateTheme({ bg: '#fdf6e3', accent: '#007aff', appearance: 'light' })
    expect(theme['--superego-bg']).toBe('#fdf6e3')
    const [bg, chrome] = [parseColour('#fdf6e3')!, parseColour(theme['--superego-chrome'])!]
    expect(Math.abs(chrome.h - bg.h)).toBeLessThan(8)
  })

  it('is brought into its appearance’s range: light enough, dark enough, never loud', () => {
    const light = parseColour(generateTheme({ bg: '#202020', accent: '#007aff', appearance: 'light' })['--superego-bg'])!
    expect(light.l).toBeGreaterThanOrEqual(0.79)
    const dark = parseColour(generateTheme({ bg: '#f0f0f0', accent: '#007aff', appearance: 'dark' })['--superego-bg'])!
    expect(dark.l).toBeLessThanOrEqual(0.35)
    for (const appearance of ['light', 'dark'] as Appearance[]) {
      const loud = parseColour(generateTheme({ bg: '#ff00ff', accent: '#007aff', appearance })['--superego-bg'])!
      expect(loud.c, appearance).toBeLessThanOrEqual(0.046)
    }
  })

  it('says which input it can’t read', () => {
    expect(() => generateTheme({ bg: 'lab(50 0 0)', accent: '#007aff', appearance: 'light' })).toThrow(/^Background: “lab\(50 0 0\)” isn't a colour/)
    expect(() => generateTheme({ bg: '#ffffff', accent: 'blue-ish', appearance: 'light' })).toThrow(/^Accent:/)
  })
})

describe('the accent', () => {
  it('is drawn as chosen in the light where it reads, and lifted in the dark', () => {
    expect(generateTheme({ bg: '#ffffff', accent: '#0050c0', appearance: 'light' })['--superego-accent']).toBe('#0050c0')
    const lifted = parseColour(generateTheme({ bg: '#1d1d1f', accent: '#0050c0', appearance: 'dark' })['--superego-accent'])!
    expect(lifted.l).toBeGreaterThan(parseColour('#0050c0')!.l)
  })

  it('carries white or dark text, whichever reads better', () => {
    expect(generateTheme({ bg: '#ffffff', accent: '#0050c0', appearance: 'light' })['--superego-accent-text']).toBe('#ffffff')
    expect(generateTheme({ bg: '#ffffff', accent: '#ffcc00', appearance: 'light' })['--superego-accent-text']).not.toBe('#ffffff')
  })

  it('is fitted into sRGB by chroma, its lightness and hue kept', () => {
    const vivid = parseColour('color(display-p3 0 1 0)')!
    const fitted = parseColour(toHex(vivid))!
    expect(Math.abs(fitted.l - vivid.l)).toBeLessThan(0.02)
    expect(Math.abs(fitted.h - vivid.h)).toBeLessThan(3)
    expect(fitted.c).toBeLessThan(vivid.c)
  })
})

describe('reading colours', () => {
  it('reads hex, rgb(), hsl(), oklch(), oklab() and color()', () => {
    const hexOf = (value: string) => toHex(parseColour(value)!)
    expect(hexOf('#36f')).toBe('#3366ff')
    expect(hexOf('rgb(51 102 255)')).toBe('#3366ff')
    expect(hexOf('rgba(51, 102, 255, 0.5)')).toBe('#3366ff80')
    expect(hexOf('hsl(225 100% 60%)')).toBe('#3366ff')
    expect(hexOf('color(srgb 0.2 0.4 1)')).toBe('#3366ff')
    expect(hexOf(toOklch('#3366ff'))).toBe('#3366ff')
    expect(hexOf('oklab(0.6 0 0)')).toBe(hexOf('oklch(0.6 0 0)'))
    expect(hexOf('color(display-p3 0.155 0.319 0.654)')).toBe('#1453ad')
    expect(parseColour('var(--x)')).toBeUndefined()
    expect(parseColour('rgb(1 2)')).toBeUndefined()
  })
})

const toOklch = (hex: string) => {
  const { l, c, h } = parseColour(hex)!
  return `oklch(${l} ${c} ${h})`
}
