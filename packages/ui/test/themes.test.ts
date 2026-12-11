// Themes (src/themes): the format's check, Superego's defaults in step with styles.css, the built-in families, a light
// and a dark theme as the root's style (the window's whole look), and themes imported from VS Code, Ghostty and iTerm2.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  BUILTIN_THEMES, DEFAULTS, GENERATED_TOKENS, THEME_FAMILIES, contrastOf, parseColour, SYNTAX_ROLES, TERMINAL_ROLES, checkTheme, fromGhostty, fromITerm, fromVsCode, importTheme,
  parseJsonc, superegoTheme, themeProblems, themeStyle, windowColours, windowProblems, type Theme,
} from '../src/themes/index.ts'
import { colourTokens } from '../src/tokens.ts'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

/** A light-dark() value's two sides (split at its top-level comma); a plain value is both. */
function sides(value: string): [string, string] {
  const inner = value.match(/^light-dark\((.*)\)$/)?.[1]
  if (!inner) return [value, value]
  let depth = 0
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '(') depth++
    else if (inner[i] === ')') depth--
    else if (inner[i] === ',' && depth === 0) return [inner.slice(0, i).trim(), inner.slice(i + 1).trim()]
  }
  throw new Error(`No comma in ${value}`)
}

describe('the format', () => {
  const good: Theme = { id: 'night', name: 'Night', appearance: 'dark', syntax: { keyword: '#ff00ff' }, terminal: { bg: 'oklch(0.2 0.02 270)' }, accent: '#3366ff' }

  it('takes a theme, every part but its name, id and appearance optional', () => {
    expect(checkTheme(good)).toBe(good)
    expect(themeProblems({ id: 'ext.plain', name: 'Plain', appearance: 'light' })).toEqual([])
  })

  it('says everything wrong with one, by where it is', () => {
    expect(themeProblems({ id: 'Bad Id', appearance: 'dim', syntax: { keywrd: '#fff', string: 'red' }, terminal: [], accent: 'var(--x)', extra: 1 })).toEqual([
      'extra: not part of a theme (id, name, appearance, syntax, terminal, ui, accent)',
      'id: "Bad Id" isn\'t lowercase letters, digits and dashes (dots between an extension\'s name and the rest)',
      'name: missing',
      'appearance: "dim" is neither "light" nor "dark"',
      `syntax.keywrd: no such role (${SYNTAX_ROLES.join(', ')})`,
      'syntax.string: "red" isn\'t a colour',
      'terminal: an object of colours by role',
      'accent: "var(--x)" isn\'t a colour',
    ])
    expect(() => checkTheme(null, 'Extension x')).toThrow(/^Extension x: A theme is an object/)
  })

  it('has a role for each syntax and terminal token', () => {
    expect(SYNTAX_ROLES).toHaveLength(Object.keys(colourTokens.syntax).length)
    expect(TERMINAL_ROLES).toContain('bright-white')
  })
})

describe('Superego’s defaults', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const root = css.match(/:root\s*\{([^}]*)\}/)![1]!
  const declared = new Map([...root.matchAll(/(--superego-[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name!, value!.trim()]))

  it('are styles.css’s, light and dark, for every terminal token and every generated one', () => {
    const themed = [...GENERATED_TOKENS, ...Object.keys(colourTokens.terminal)]
    expect(Object.keys(DEFAULTS).sort()).toEqual(themed.sort())
    // Out of step: `pnpm --filter @superegotools/ui theme:css` writes the generated ones.
    for (const token of themed) expect([token, DEFAULTS[token as keyof typeof DEFAULTS]]).toEqual([token, sides(declared.get(token)!)])
  })
})

describe('the built-in families', () => {
  it('are Superego’s and a few others, each a light and a dark theme with every role', () => {
    expect(THEME_FAMILIES.map((f) => f.id)).toEqual(['superego', 'github', 'catppuccin', 'rose-pine', 'zenbones'])
    for (const family of THEME_FAMILIES) expect([family.light.appearance, family.dark.appearance], family.id).toEqual(['light', 'dark'])
    expect(BUILTIN_THEMES).toHaveLength(8)
    for (const theme of BUILTIN_THEMES) {
      expect(themeProblems(theme), theme.id).toEqual([])
      expect(Object.keys(theme.syntax!).sort(), theme.id).toEqual([...SYNTAX_ROLES].sort())
      expect(Object.keys(theme.terminal!).sort(), theme.id).toEqual([...TERMINAL_ROLES].sort())
    }
  })

  it('read as their authors made them: the window keeps their ground, and their text where it passes', () => {
    for (const theme of BUILTIN_THEMES) {
      const { colours, problems } = windowColours(theme)
      expect(problems, theme.id).toEqual([])
      expect(colours['--superego-bg'], theme.id).toBe((theme.ui?.bg ?? theme.terminal!.bg)!.toLowerCase())
      const fg = (theme.ui?.fg ?? theme.terminal!.fg)!
      if (contrastOf(fg, colours['--superego-bg']) >= 8) expect(colours['--superego-text'], theme.id).toBe(fg.toLowerCase())
    }
  })

  it('keep text, secondary text, code, field edges and links readable at every contrast', () => {
    for (const theme of BUILTIN_THEMES) {
      for (const contrast of [0, 0.5, 1]) {
        const { colours } = windowColours(theme, { contrast })
        const on = (token: keyof typeof colours, ground: keyof typeof colours = '--superego-bg') => contrastOf(colours[token], colours[ground])
        const at = `${theme.id} at ${contrast}`
        expect(on('--superego-text'), `text, ${at}`).toBeGreaterThanOrEqual(7)
        expect(on('--superego-muted'), `muted, ${at}`).toBeGreaterThanOrEqual(4.5)
        expect(on('--superego-faint'), `faint, ${at}`).toBeGreaterThanOrEqual(4.5)
        expect(on('--superego-field-edge'), `field edge, ${at}`).toBeGreaterThanOrEqual(3)
        expect(on('--superego-link'), `links, ${at}`).toBeGreaterThanOrEqual(4.5)
        for (const role of SYNTAX_ROLES) {
          expect(on(`--superego-syntax-${role}`), `${role}, ${at}`).toBeGreaterThanOrEqual(4.5)
          expect(on(`--superego-syntax-${role}`, '--superego-surface'), `${role} in a well, ${at}`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })
})

describe('applying a light and a dark theme', () => {
  const light: Theme = { id: 'day', name: 'Day', appearance: 'light', syntax: { keyword: '#aa0000', inserted: '#00aa00' }, terminal: { bg: '#fafafa', red: '#cc2200' }, accent: '#0000aa' }
  const dark: Theme = { id: 'night', name: 'Night', appearance: 'dark', syntax: { keyword: '#ff5555' } }

  it('sets the window’s whole look as light-dark(), the other side Superego’s, and leaves what comes out as the default', () => {
    const style = themeStyle(light, dark)
    expect(style['--superego-bg']).toBe(`light-dark(#fafafa, ${DEFAULTS['--superego-bg']![1]})`)
    expect(style['--superego-accent']).toMatch(/^light-dark\(#0000aa, /)
    expect(style['--superego-syntax-keyword']).toBe('light-dark(#aa0000, #ff5555)') // both read as given
    expect(style['--superego-terminal-red']).toBe(`light-dark(#cc2200, ${DEFAULTS['--superego-terminal-red']![1]})`)
    expect(style['--superego-terminal-bg']).toBeUndefined() // the terminal's on the window's ground
    expect(style['--superego-terminal-blue']).toBeUndefined()
  })

  it('lifts code colours that don’t read, keeping their hue', () => {
    const faint: Theme = { id: 'faint', name: 'Faint', appearance: 'light', syntax: { comment: '#cccccc', string: '#88cc88' } }
    const { colours } = windowColours(faint)
    expect(contrastOf(colours['--superego-syntax-comment'], colours['--superego-bg'])).toBeGreaterThanOrEqual(4.5)
    const [given, drawn] = [parseColour('#88cc88')!, parseColour(colours['--superego-syntax-string'])!]
    expect(drawn.l).toBeLessThan(given.l)
    expect(Math.abs(drawn.h - given.h)).toBeLessThan(6)
  })

  it('makes statuses, machines and diffs from the theme’s own hues', () => {
    const style = windowColours(light).colours
    const red = parseColour('#cc2200')!
    expect(Math.abs(parseColour(style['--superego-status-error-text'])!.h - red.h)).toBeLessThan(6)
    // Diffs: its inserted lines' green, not Superego's.
    expect(Math.abs(parseColour(style['--superego-diff-added-text'])!.h - parseColour('#00aa00')!.h)).toBeLessThan(6)
    expect(style['--superego-diff-added-bg']).toMatch(/^#\w{6}[0-9a-f]{2}$/)
    // What it leaves out (its blue): Superego's.
    expect(style['--superego-machine-6']).toBe(DEFAULTS['--superego-machine-6']![0])
  })

  it('sets nothing for Superego’s own, and takes the contrast', () => {
    const [l, d] = [superegoTheme('light'), superegoTheme('dark')]
    expect(themeStyle(l, d)).toEqual({})
    expect(themeStyle(l, d, { contrast: 0.5 })).toEqual({})
    const more = themeStyle(l, d, { contrast: 1 })
    expect(Object.keys(more)).toContain('--superego-muted')
    expect(more['--superego-bg']).toBeUndefined()
  })

  it('takes the theme’s blue for its accent where it has none, text on it whichever reads', () => {
    const night: Theme = { id: 'night', name: 'Night', appearance: 'dark', terminal: { bg: '#101018', fg: '#d0d0e0', blue: '#88aaff' } }
    const { colours } = windowColours(night)
    expect(Math.abs(parseColour(colours['--superego-accent'])!.h - parseColour('#88aaff')!.h)).toBeLessThan(4) // lifted a little, in the dark
    expect(colours['--superego-accent-text']).not.toBe('#ffffff')
  })

  it('says which colours it couldn’t read, and goes on with Superego’s', () => {
    const odd: Theme = { id: 'odd', name: 'Odd', appearance: 'dark', terminal: { bg: 'lab(20 0 0)' }, accent: 'rgb(nope)' }
    expect(windowProblems(superegoTheme('light'), odd)).toEqual([
      'Odd\'s background: “lab(20 0 0)” isn\'t a colour the window\'s colours can be made from',
      'Odd\'s accent: “rgb(nope)” isn\'t a colour the window\'s colours can be made from',
    ])
    expect(themeStyle(superegoTheme('light'), odd)['--superego-bg']).toBeUndefined()
  })
})

describe('importing', () => {
  it('maps a VS Code theme’s scopes onto the syntax roles and its terminal colours onto the terminal’s', () => {
    const theme = fromVsCode(parseJsonc(fixture('vscode-theme.jsonc')), 'fallback')
    expect(theme.name).toBe('Fixture Night')
    expect(theme.appearance).toBe('dark')
    expect(theme.syntax).toEqual({
      keyword: '#cc66ff', // keyword.control: the most specific rule, over `keyword`
      string: '#00cc00', // a descendant selector (`source.js string`) doesn't count
      number: '#ff8800',
      comment: '#606070',
      function: '#4488ff',
      type: '#eeee00', // no entity.name.type: support.type, the next scope
      tag: '#ff4444',
      attribute: '#ffaa44',
      definition: '#88ccff',
      meta: '#999999',
      inserted: '#33dd33',
      deleted: '#dd3333',
      // invalid: `white` isn't a colour a theme gives, so the default stays
    })
    expect(theme.terminal).toEqual({
      'fg': '#d0d0e0', 'bg': '#101018', 'cursor': '#ffcc00', 'selection': '#33335580',
      'black': '#000000', 'red': '#ff0000', 'bright-white': '#ffffff',
    })
  })

  it('tells a VS Code theme’s appearance from its background when it has no type', () => {
    expect(fromVsCode({ colors: { 'editor.background': '#fdf6e3' } }, 'Paper').appearance).toBe('light')
    expect(() => fromVsCode({ tokenColors: [] }, 'Empty')).toThrow(/No colours found/)
  })

  it('reads a Ghostty theme’s palette into the terminal’s roles', () => {
    expect(fromGhostty(fixture('ghostty-theme'), 'Tomorrow')).toEqual({
      name: 'Tomorrow', appearance: 'dark',
      terminal: { 'black': '#1d1f21', 'red': '#cc6666', 'bright-white': '#ffffff', 'bg': '#1d1f21', 'fg': '#c5c8c6', 'cursor': '#c5c8c6', 'selection': '#373b41' },
    })
  })

  it('reads a Ghostty theme’s quoted colours', () => {
    expect(fromGhostty('foreground = "#2C363C"\nbackground = "#F0EDEC"\n# black\npalette = 0=#F0EDEC\n', 'Paper')).toEqual({
      name: 'Paper', appearance: 'light', terminal: { fg: '#2C363C', bg: '#F0EDEC', black: '#F0EDEC' },
    })
  })

  it('reads an iTerm2 preset, P3 colours as display-p3, alpha kept', () => {
    expect(fromITerm(fixture('iterm.itermcolors'), 'Paper')).toEqual({
      name: 'Paper', appearance: 'light',
      terminal: { black: '#000000', blue: 'color(display-p3 0.25 0.5 1)', bg: '#f8f8f8', selection: '#99ccff80' },
    })
  })

  it('tells each kind of file apart, naming it by the file where it has no name', () => {
    expect(importTheme(fixture('vscode-theme.jsonc'), 'x.json').name).toBe('Fixture Night')
    expect(importTheme(fixture('ghostty-theme'), '/Users/me/themes/Tomorrow Night').name).toBe('Tomorrow Night')
    expect(importTheme(fixture('iterm.itermcolors'), 'Paper.itermcolors').name).toBe('Paper')
    expect(importTheme(JSON.stringify({ name: 'Mine', appearance: 'light', syntax: { keyword: '#123456' } }), 'mine.json'))
      .toEqual({ name: 'Mine', appearance: 'light', syntax: { keyword: '#123456' } })
    expect(() => importTheme(JSON.stringify({ name: 'Mine', appearance: 'light', syntax: { keyword: 'blue' } }), 'mine.json')).toThrow(/syntax.keyword/)
    expect(() => importTheme('hello', 'notes.txt')).toThrow(/Not a theme this reads/)
    expect(() => importTheme('{ nope', 'broken.json')).toThrow(/^Not JSON/)
  })
})
