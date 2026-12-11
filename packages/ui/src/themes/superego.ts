// Superego's own colours for the window, code, the terminal and diffs, light and dark: the defaults styles.css declares, as data,
// for a theme to fall back on where it leaves a role out. All but the terminal's are generated (derive.ts) from
// Superego's grounds, its accent and a contrast of .5; the terminal's are its own picks.
// `pnpm --filter @superegotools/ui theme:css` writes the generated ones into styles.css, so the first paint needs no script;
// test/themes.test.ts keeps the two in step. The default theme, "Superego", is these and nothing else: choosing it sets
// nothing on the window's root.
import type { ColourToken } from '../tokens.ts'
import { GENERATED_TOKENS, SUPEREGO_GROUNDS, generateTheme } from './derive.ts'
import type { Appearance, Theme } from './format.ts'

/** The default theme's (and its family's) id: chosen, the window keeps styles.css's colours. */
export const DEFAULT_THEME = 'superego'

/** Superego's accent: the window's, where a theme has none of its own. */
export const DEFAULT_ACCENT = 'color(display-p3 0.155 0.319 0.654)'

/** The contrast as it comes: Superego's own measure (0 the floors, 1 the most; Increase contrast is 1). */
export const DEFAULT_CONTRAST = 0.5

/** The default theme, for either picker: it has no colours of its own. */
export const superegoTheme = (appearance: Appearance): Theme => ({ id: DEFAULT_THEME, name: 'Superego', appearance })

type Pair = [light: string, dark: string]
const same = (value: string): Pair => [value, value]

const generated = SUPEREGO_GROUNDS.map((bg, i) => generateTheme({ bg, accent: DEFAULT_ACCENT, contrast: DEFAULT_CONTRAST, appearance: i ? 'dark' : 'light' }))

/** Each themed token's default, light and dark. */
export const DEFAULTS: Partial<Record<ColourToken, Pair>> = {
  ...Object.fromEntries(GENERATED_TOKENS.map((token) => [token, [generated[0]![token], generated[1]![token]]])),
  '--superego-terminal-fg': same('var(--superego-text)'),
  '--superego-terminal-bg': same('var(--superego-bg)'),
  '--superego-terminal-cursor': same('var(--superego-accent)'),
  '--superego-terminal-selection': ['color-mix(in srgb, var(--superego-accent) 25%, var(--superego-bg))', 'color-mix(in srgb, var(--superego-accent) 45%, var(--superego-bg))'],
  '--superego-terminal-black': ['#1d1d1f', '#48484a'],
  '--superego-terminal-red': ['#c9241b', '#ff6961'],
  '--superego-terminal-green': ['#1a7f37', '#4cd964'],
  '--superego-terminal-yellow': ['#946200', '#ffd60a'],
  '--superego-terminal-blue': ['#0a5fd6', '#64a8ff'],
  '--superego-terminal-magenta': ['#a23ec4', '#da8fff'],
  '--superego-terminal-cyan': ['#0a7c8c', '#5ac8fa'],
  '--superego-terminal-white': ['#8e8e93', '#d1d1d6'],
  '--superego-terminal-bright-black': ['#636366', '#8e8e93'],
  '--superego-terminal-bright-red': ['#e0382d', '#ff8f88'],
  '--superego-terminal-bright-green': ['#24963f', '#7ee08f'],
  '--superego-terminal-bright-yellow': ['#b07800', '#ffe066'],
  '--superego-terminal-bright-blue': ['#2f7cf6', '#8cc0ff'],
  '--superego-terminal-bright-magenta': ['#bf5af2', '#e5b0ff'],
  '--superego-terminal-bright-cyan': ['#1695a8', '#8ad8fb'],
  '--superego-terminal-bright-white': ['#c7c7cc', '#ffffff'],
}
