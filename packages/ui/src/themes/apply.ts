// A light theme and a dark one, as the window's root takes them: each the window's whole look. Its colours (the
// window's own, code's, statuses', machines', diffs') are generated for each side from the theme's ground, text, links,
// accent, terminal palette and code colours, at a contrast (derive.ts); Superego's where it gives none. The terminal's
// sixteen colours, cursor and selection are the theme's as given, on the window's ground; each is set as
// light-dark(<light>, <dark>). A role that comes out as the default on both sides isn't set, so styles.css's own stays.
import type { ColourToken } from '../tokens.ts'
import { GENERATED_TOKENS, SUPEREGO_GROUNDS, generateTheme, type GenerateOptions, type GeneratedTheme, type Palette } from './derive.ts'
import { SYNTAX_ROLES, TERMINAL_ROLES, type Color, type Theme } from './format.ts'
import { parseColour } from './oklch.ts'
import { DEFAULTS, DEFAULT_ACCENT, DEFAULT_CONTRAST } from './superego.ts'

/** How the window takes its colours, besides the two themes. */
export type WindowOptions = {
  /** 0–1: from the floors (WCAG AA) to the most; Superego's own at .5. */
  contrast?: number
}

/** The terminal's roles a theme colours as given: all but its ground and text, which are the window's. */
const TERMINAL_TOKENS = TERMINAL_ROLES.filter((role) => role !== 'bg' && role !== 'fg')
  .map((role) => [`--superego-terminal-${role}` as ColourToken, role] as const)

/** The hues of a theme's that its statuses, machines and diffs are made from. */
const PALETTE_ROLES = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'] as const

/** Every custom property `themeStyle` may set: what to clear before setting a new pair's. */
export const THEMED_PROPERTIES: readonly string[] = [...GENERATED_TOKENS, ...TERMINAL_TOKENS.map(([token]) => token)]

/** A theme's ground and text: its own (`ui`), else its terminal's; none for a theme with no ground. */
export function groundOf(theme: Theme): { bg: Color; fg?: Color } | undefined {
  const bg = theme.ui?.bg ?? theme.terminal?.bg
  if (!bg) return undefined
  const fg = theme.ui?.fg ?? theme.terminal?.fg
  return fg ? { bg, fg } : { bg }
}

/** The theme's accent: its own, else its blue where it has a ground of its own. */
export const windowAccent = (theme: Theme): Color | undefined =>
  theme.accent ?? (groundOf(theme) ? theme.terminal?.blue ?? theme.syntax?.function : undefined)

/**
 * What the generator takes for `theme`: its ground (Superego's where it has none), text, links, accent (Superego's
 * where it has none), text on its accent, terminal palette and code colours, and the contrast. A colour that doesn't
 * read is left out (Superego's taken), and said why.
 */
export function windowInputs(theme: Theme, options: WindowOptions = {}): { inputs: GenerateOptions; problems: string[] } {
  const { appearance } = theme
  const problems: string[] = []
  const readable = (colour: Color | undefined, what: string): Color | undefined => {
    if (!colour) return undefined
    if (parseColour(colour)) return colour
    problems.push(`${theme.name}'s ${what}: “${colour}” isn't a colour the window's colours can be made from`)
    return undefined
  }
  const ground = groundOf(theme)
  const bg = readable(ground?.bg, 'background')
  const themed = readable(windowAccent(theme), 'accent')
  const inputs: GenerateOptions = {
    bg: bg ?? SUPEREGO_GROUNDS[appearance === 'light' ? 0 : 1],
    accent: themed ?? DEFAULT_ACCENT,
    contrast: options.contrast ?? DEFAULT_CONTRAST,
    appearance,
  }
  if (bg) {
    const text = readable(ground?.fg, 'text')
    const link = readable(theme.ui?.link ?? theme.terminal?.blue, 'links')
    if (text) inputs.text = text
    if (link) inputs.link = link
  }
  const accentText = themed ? readable(theme.ui?.['accent-text'], 'text on its accent') : undefined
  if (accentText) inputs.accentText = accentText
  const palette: Palette = {}
  for (const role of PALETTE_ROLES) {
    const colour = readable(theme.terminal?.[role], `terminal ${role}`)
    if (colour) palette[role] = colour
  }
  for (const role of ['inserted', 'deleted'] as const) {
    const colour = readable(theme.syntax?.[role], `code's ${role}`)
    if (colour) palette[role] = colour
  }
  if (Object.keys(palette).length) inputs.palette = palette
  const syntax: GenerateOptions['syntax'] = {}
  for (const role of SYNTAX_ROLES) {
    const colour = readable(theme.syntax?.[role], `code's ${role}`)
    if (colour) syntax[role] = colour
  }
  if (Object.keys(syntax).length) inputs.syntax = syntax
  return { inputs, problems: [...new Set(problems)] }
}

/** The window's colours for `theme`'s side, and what couldn't be read on the way. */
export function windowColours(theme: Theme, options: WindowOptions = {}): { colours: GeneratedTheme; problems: string[] } {
  const { inputs, problems } = windowInputs(theme, options)
  return { colours: generateTheme(inputs), problems }
}

/** What the two themes give that the window can't use, one line each: to show where they're chosen. */
export function windowProblems(light: Theme, dark: Theme, options: WindowOptions = {}): string[] {
  return [...new Set([...windowInputs(light, options).problems, ...windowInputs(dark, options).problems])]
}

/**
 * The custom properties for `light` and `dark` together, to set on the root; those that come out as the defaults on
 * both sides are left out.
 */
export function themeStyle(light: Theme, dark: Theme, options: WindowOptions = {}): Record<string, string> {
  const [l, d] = [windowColours(light, options).colours, windowColours(dark, options).colours]
  const values: [ColourToken, string | undefined, string | undefined][] = [
    ...GENERATED_TOKENS.map((token): [ColourToken, string, string] => [token, l[token], d[token]]),
    ...TERMINAL_TOKENS.map(([token, role]): [ColourToken, string | undefined, string | undefined] => [token, light.terminal?.[role], dark.terminal?.[role]]),
  ]
  const style: Record<string, string> = {}
  for (const [token, lightValue, darkValue] of values) {
    const [lightDefault, darkDefault] = DEFAULTS[token]!
    if ((lightValue ?? lightDefault) === lightDefault && (darkValue ?? darkDefault) === darkDefault) continue
    style[token] = `light-dark(${lightValue ?? lightDefault}, ${darkValue ?? darkDefault})`
  }
  return style
}
