// A theme's whole look from a few of its colours: its ground (the background), accent, text, links, terminal palette
// and code colours, at a contrast (0–1, Superego's own at .5). Everything is derived or checked in OKLCH, tinted with
// the ground's hue: each surface a step of lightness off the ground; text, lines, code and the semantic colours
// (statuses, machines, diffs, in the theme's own hues) solved for their contrast with what they're drawn on, so they read
// whatever the theme. Contrast moves each target between a floor (at 0) and more (at 1), through Superego's own measure
// (at .5). The floors are WCAG's AA: text 7:1 (AAA), secondary and tertiary text, links, code and the semantic words
// 4.5:1, a field's edge, the accent and status marks 3:1 (non-text UI). A ground that would leave no room for them is
// brought into range (lightness for its appearance, a bounded chroma), so no theme comes out unreadable. Only the
// terminal's colours are the theme's as given (apply.ts).
import type { ColourToken } from '../tokens.ts'
import { SYNTAX_ROLES, type Appearance, type Color, type SyntaxRole } from './format.ts'
import { contrastRatio, fitGamut, luminance, parseColour, rgbToOklch, toHex, type Oklch } from './oklch.ts'

export type GenerateOptions = {
  /** The ground: the sheet's colour, brought into range for `appearance` (clampGround). */
  bg: Color
  /** The accent as chosen: drawn as is where it reads (3:1 on the ground), lifted a little in the dark. */
  accent: Color
  /** 0 (the floors) to 1 (the most); .5 is Superego's own. */
  contrast?: number
  appearance: Appearance
  /** A theme's text, for its hue and chroma, and its contrast at .5 where that's above the floor. */
  text?: Color | undefined
  /** A theme's links, for their hue and chroma. */
  link?: Color | undefined
  /** A theme's text on its accent: taken as given. */
  accentText?: Color | undefined
  /** A theme's hues (its terminal's), for statuses, machines and diffs; Superego's for one it leaves out. */
  palette?: Palette | undefined
  /** A theme's code colours, each kept where it reads and taken further from the ground where it doesn't. */
  syntax?: Partial<Record<SyntaxRole, Color>> | undefined
}

/** The hues a theme's statuses, machines and diffs come from: its terminal's, its diffs' own (`inserted`, `deleted`). */
export type Palette = Partial<Record<'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'inserted' | 'deleted', Color>>

/** Every token `generateTheme` gives, in styles.css's order of roles. */
export const GENERATED_TOKENS = [
  '--superego-bg', '--superego-sidebar-bg', '--superego-chrome', '--superego-ground', '--superego-line', '--superego-fill',
  '--superego-surface', '--superego-pane-tab', '--superego-bubble', '--superego-code-chip', '--superego-raised', '--superego-border',
  '--superego-text', '--superego-chrome-text', '--superego-muted', '--superego-faint', '--superego-accent', '--superego-accent-text', '--superego-link',
  '--superego-selected', '--superego-hover', '--superego-control', '--superego-control-active', '--superego-field-bg',
  '--superego-field-edge', '--superego-track',
  '--superego-status-working', '--superego-status-done', '--superego-status-blocked', '--superego-status-error', '--superego-status-idle',
  '--superego-status-blocked-text', '--superego-status-error-text', '--superego-status-success',
  '--superego-machine-1', '--superego-machine-2', '--superego-machine-3', '--superego-machine-4',
  '--superego-machine-5', '--superego-machine-6', '--superego-machine-7', '--superego-machine-8',
  '--superego-diff-added', '--superego-diff-removed', '--superego-diff-added-bg', '--superego-diff-removed-bg',
  '--superego-diff-added-text', '--superego-diff-removed-text', '--superego-diff-edit-added-bg', '--superego-diff-edit-removed-bg',
  '--superego-diff-fence-added-bg', '--superego-diff-fence-removed-bg',
  ...SYNTAX_ROLES.map((role) => `--superego-syntax-${role}` as const),
] as const satisfies readonly ColourToken[]

export type GeneratedToken = (typeof GENERATED_TOKENS)[number]
export type GeneratedTheme = Record<GeneratedToken, string>

type Pair<T> = [light: T, dark: T]
/** A target at contrast 0, .5 and 1 (the middle one for light and dark where they differ). */
type Anchors = [low: number, mid: number | Pair<number>, high: number]

/** Superego's own grounds, light and dark. */
export const SUPEREGO_GROUNDS: Pair<Color> = ['#ffffff', '#1d1d1f']

/** The ground's range for each appearance: lightness, and at most this chroma (a tint, not a colour). */
const GROUND_RANGE: Record<Appearance, { min: number; max: number; chroma: number }> = {
  light: { min: 0.8, max: 1, chroma: 0.035 },
  dark: { min: 0.12, max: 0.34, chroma: 0.045 },
}

/** The hue Superego's own greys lean to (a cool one, as macOS's), and how far, for a ground with none of its own. */
const NEUTRAL = { h: 286, c: 0.004 }

/**
 * Surfaces: how far each sits from the ground in lightness, light and dark (Superego's own, measured), at contrast .5;
 * contrast scales the steps (SPREAD). Controls keep theirs, and in the dark stop at `darkMost`, where text still reads
 * on them.
 */
const SURFACES: Partial<Record<GeneratedToken, { step: Pair<number>; control?: { darkMost: number } }>> = {
  '--superego-sidebar-bg': { step: [-0.038, 0.037] },
  // The window's side: a notch quieter than the sheet, so the thread leads.
  '--superego-chrome': { step: [-0.047, 0.025] },
  '--superego-ground': { step: [-0.059, -0.04] },
  '--superego-surface': { step: [-0.035, 0.038] },
  '--superego-pane-tab': { step: [-0.017, 0.025] },
  '--superego-raised': { step: [0, 0.062] },
  '--superego-control': { step: [0, 0.237], control: { darkMost: 0.5 } },
  '--superego-control-active': { step: [-0.083, 0.308], control: { darkMost: 0.56 } },
  '--superego-field-bg': { step: [0, 0.054] },
}
const SPREAD: Anchors = [0.75, 1, 1.5]

/** What text is drawn on: it reads on each. */
const TEXT_GROUNDS: GeneratedToken[] = ['--superego-bg', '--superego-chrome', '--superego-sidebar-bg', '--superego-surface', '--superego-pane-tab', '--superego-raised', '--superego-field-bg', '--superego-bubble']

/**
 * Text and lines: solved to exactly their target with the sheet (or `against`), and at least their floor with each of
 * `on`.
 */
const LEVELS: Partial<Record<GeneratedToken, { anchors: Anchors; on: GeneratedToken[]; tone: 'text' | 'surface'; against?: GeneratedToken }>> = {
  '--superego-text': { anchors: [7, [15, 13.2], 19], on: TEXT_GROUNDS, tone: 'text' },
  // Text on the window's side: a notch under the sheet's.
  '--superego-chrome-text': { anchors: [7, [10.2, 10.3], 15], on: ['--superego-chrome'], tone: 'text', against: '--superego-chrome' },
  '--superego-muted': { anchors: [5.5, [7, 7.8], 9.5], on: TEXT_GROUNDS, tone: 'text' },
  '--superego-faint': { anchors: [4.5, 4.5, 5.5], on: TEXT_GROUNDS, tone: 'text' },
  '--superego-line': { anchors: [1.18, [1.28, 1.34], 1.7], on: ['--superego-bg'], tone: 'surface' },
  '--superego-border': { anchors: [1.35, [1.52, 1.73], 2.4], on: ['--superego-bg'], tone: 'surface' },
  '--superego-track': { anchors: [1.3, [1.41, 1.84], 2.3], on: ['--superego-bg'], tone: 'surface' },
  '--superego-field-edge': { anchors: [3, 3, 4.5], on: ['--superego-bg', '--superego-field-bg', '--superego-raised', '--superego-chrome'], tone: 'surface' },
  '--superego-status-idle': { anchors: [1.5, [1.61, 2.06], 2.6], on: ['--superego-bg'], tone: 'surface' },
}

/** A mark (3:1, non-text) and a word (4.5:1) at contrast 0–.5, more toward 1. */
const MARK: Anchors = [3, 3, 4.5]
const WORD: Anchors = [4.5, 4.5, 7]

/**
 * Where each of a palette's names sits in OKLCH's hue circle. A theme's colour is taken for its name only near it (and
 * with some chroma): a terminal's "green" that's teal (Rosé Pine's pine) leaves Merged and the green machine Superego's
 * green, so statuses keep their meaning and machines eight distinct hues. Diffs' own colours (`inserted`, `deleted`) are
 * taken as given.
 */
const HUE_OF: Partial<Record<keyof Palette, number>> = { red: 27, yellow: 95, green: 145, cyan: 200, blue: 260, magenta: 325 }
const HUE_NEAR = 45
function isHue(name: keyof Palette, colour: Oklch): boolean {
  const at = HUE_OF[name]
  if (at === undefined) return true
  const off = Math.abs(((colour.h - at + 540) % 360) - 180)
  return colour.c >= 0.03 && off <= HUE_NEAR
}

/** A theme's hues, read: what the semantic colours are made from. */
type Hues = Partial<Record<keyof Palette, Oklch>>
const orange = (h: Hues) => h.red && h.yellow ? mixLab(h.red, h.yellow, 0.5) : undefined
const muted = (colour: Oklch | undefined, by: number) => colour && { ...colour, c: colour.c * by }

/**
 * The semantic colours: Superego's own (`colour`), or made from the theme's hues (`from`) where it gives them; either kept
 * where it reads, else taken from the ground until it does.
 */
const SEMANTIC: Partial<Record<GeneratedToken, { colour: Pair<Color>; from: (h: Hues) => Oklch | undefined; anchors: Anchors; on: GeneratedToken[] }>> = {
  '--superego-status-blocked': { colour: ['#ff8d28', '#ff9230'], from: orange, anchors: MARK, on: ['--superego-bg'] },
  '--superego-status-error': { colour: ['#ff383c', '#ff4245'], from: (h) => h.red, anchors: MARK, on: ['--superego-bg'] },
  '--superego-status-blocked-text': { colour: ['#c26a00', '#ff9f0a'], from: orange, anchors: WORD, on: TEXT_GROUNDS },
  '--superego-status-error-text': { colour: ['#d70015', '#ff6961'], from: (h) => h.red, anchors: WORD, on: TEXT_GROUNDS },
  '--superego-status-success': { colour: ['#248a3d', '#30d158'], from: (h) => h.green, anchors: WORD, on: TEXT_GROUNDS },
  // Machines' names and dots, on the side as well as the sheet: eight hues, the theme's six and two between them.
  '--superego-machine-1': { colour: ['#0e7a84', '#5ccbd2'], from: (h) => h.cyan, anchors: WORD, on: TEXT_GROUNDS }, // teal
  '--superego-machine-2': { colour: ['#7a4cc2', '#b89cf6'], from: (h) => h.magenta, anchors: WORD, on: TEXT_GROUNDS }, // violet
  '--superego-machine-3': { colour: ['#b05200', '#f2a35c'], from: orange, anchors: WORD, on: TEXT_GROUNDS }, // orange
  '--superego-machine-4': { colour: ['#2e7b39', '#7dd088'], from: (h) => h.green, anchors: WORD, on: TEXT_GROUNDS }, // green
  '--superego-machine-5': { colour: ['#b5366d', '#f08db8'], from: (h) => h.red && h.magenta ? mixLab(h.red, h.magenta, 0.5) : undefined, anchors: WORD, on: TEXT_GROUNDS }, // rose
  '--superego-machine-6': { colour: ['#2c62c4', '#85acf6'], from: (h) => h.blue, anchors: WORD, on: TEXT_GROUNDS }, // blue
  '--superego-machine-7': { colour: ['#7d6800', '#dcc35c'], from: (h) => h.yellow, anchors: WORD, on: TEXT_GROUNDS }, // ochre
  '--superego-machine-8': { colour: ['#8a5636', '#d8a988'], from: (h) => muted(orange(h), 0.45), anchors: WORD, on: TEXT_GROUNDS }, // brown
  '--superego-diff-added': { colour: ['#248a3d', '#30d158'], from: (h) => h.inserted ?? h.green, anchors: WORD, on: TEXT_GROUNDS },
  '--superego-diff-removed': { colour: ['#d70015', '#ff6961'], from: (h) => h.deleted ?? h.red, anchors: WORD, on: TEXT_GROUNDS },
  '--superego-diff-added-text': { colour: ['#1d6e32', '#a6f0b8'], from: (h) => h.inserted ?? h.green, anchors: WORD, on: TEXT_GROUNDS },
  '--superego-diff-removed-text': { colour: ['#b3261e', '#ffb3ad'], from: (h) => h.deleted ?? h.red, anchors: WORD, on: TEXT_GROUNDS },
}

/** Code's colours, Superego's own: a colour, or one of the window's (comments as tertiary text, say). */
const SYNTAX: Record<SyntaxRole, Pair<Color> | GeneratedToken> = {
  keyword: ['#a626a4', '#c792ea'],
  string: ['#50a14f', '#a5d68a'],
  number: ['#b76b01', '#f2b46d'],
  comment: '--superego-faint',
  function: ['#2f6fdb', '#82aaff'],
  type: ['#c18401', '#ffcb6b'],
  tag: ['#e45649', '#f07178'],
  attribute: ['#986801', '#e0c08a'],
  definition: ['#0f6e8a', '#89ddff'],
  meta: '--superego-muted',
  inserted: ['#2f7d32', '#a5d68a'],
  deleted: ['#c0392b', '#f07178'],
  invalid: '--superego-status-error-text',
}
/** What code is drawn on: the sheet, and wells. */
const CODE_GROUNDS: GeneratedToken[] = ['--superego-bg', '--superego-surface']

/**
 * Tints: a colour at a little alpha over whatever it's on, contrast scaling the alpha (SPREAD): text's, or a diff's
 * (Superego's own, or the theme's).
 */
const TINTS: Partial<Record<GeneratedToken, { colour?: Pair<Color>; from?: (h: Hues) => Oklch | undefined; alpha: Pair<number> }>> = {
  '--superego-selected': { alpha: [0.07, 0.08] },
  '--superego-hover': { alpha: [0.04, 0.05] },
  '--superego-fill': { alpha: [0.05, 0.06] },
  '--superego-code-chip': { alpha: [0.055, 0.08] },
  '--superego-diff-added-bg': { colour: ['#34c759', '#30d158'], from: (h) => h.inserted ?? h.green, alpha: [0.12, 0.11] },
  '--superego-diff-removed-bg': { colour: ['#ff3b30', '#ff453a'], from: (h) => h.deleted ?? h.red, alpha: [0.09, 0.12] },
  '--superego-diff-edit-added-bg': { colour: ['#34c759', '#30d158'], from: (h) => h.inserted ?? h.green, alpha: [0.14, 0.15] },
  '--superego-diff-edit-removed-bg': { colour: ['#ff3b30', '#ff453a'], from: (h) => h.deleted ?? h.red, alpha: [0.11, 0.15] },
  '--superego-diff-fence-added-bg': { colour: ['#2ea043', '#2ea043'], from: (h) => h.inserted ?? h.green, alpha: [0.12, 0.18] },
  '--superego-diff-fence-removed-bg': { colour: ['#cf222e', '#f85149'], from: (h) => h.deleted ?? h.red, alpha: [0.1, 0.16] },
}

const LIFT_IN_DARK = 0.08
/**
 * Your messages: how much of the accent tints them, and how far their lightness sits from what they're on (light, dark;
 * contrast scales it as it does the surfaces'). In the light the ground is near white, where a tint alone barely shows:
 * the bubble steps down off it as a well does, or it's the sheet's own white.
 */
const BUBBLE: { tint: Pair<number>; step: Pair<number> } = { tint: [0.09, 0.14], step: [-0.035, 0] }

/** Contrast clamped into 0–1: anything else (NaN, a typo) is Superego's .5. */
export const clampContrast = (contrast: number | undefined) =>
  typeof contrast === 'number' && Number.isFinite(contrast) ? Math.min(1, Math.max(0, contrast)) : 0.5

/** A target at contrast `c`: along its anchors, low to mid over 0–.5, mid to high over .5–1. */
function along([low, mid, high]: Anchors, c: number, dark: boolean): number {
  const m = Array.isArray(mid) ? mid[dark ? 1 : 0] : mid
  return c <= 0.5 ? low + (m - low) * (c / 0.5) : m + (high - m) * ((c - 0.5) / 0.5)
}

function read(colour: Color, what: string): Oklch {
  const parsed = parseColour(colour)
  if (!parsed) throw new Error(`${what}: “${colour}” isn't a colour this reads (hex, rgb(), hsl(), oklch(), oklab() or color())`)
  return parsed
}

/** `colour` as an opaque colour (over white or black, by `appearance`), brought into its appearance's range. */
export function clampGround(colour: Oklch, appearance: Appearance): Oklch {
  const { min, max, chroma } = GROUND_RANGE[appearance]
  const solid = colour.alpha < 1 ? mixLab({ l: appearance === 'light' ? 1 : 0, c: 0, h: 0, alpha: 1 }, colour, colour.alpha) : colour
  return fitGamut({ l: Math.min(max, Math.max(min, solid.l)), c: Math.min(chroma, solid.c), h: solid.h, alpha: 1 })
}

/** `b` mixed into `a`, `p` (0–1) of `b`, in OKLab. */
function mixLab(a: Oklch, b: Oklch, p: number): Oklch {
  const lab = (x: Oklch) => [x.l, x.c * Math.cos(x.h * Math.PI / 180), x.c * Math.sin(x.h * Math.PI / 180)]
  const [x, y] = [lab(a), lab(b)]
  const [l, A, B] = [0, 1, 2].map((i) => x[i]! * (1 - p) + y[i]! * p) as [number, number, number]
  const c = Math.hypot(A, B)
  return { l, c, h: c < 1e-6 ? a.h : (Math.atan2(B, A) * 180 / Math.PI + 360) % 360, alpha: 1 }
}

/** A hue and chroma at lightness `l`, fitted into sRGB and rounded as it will be drawn. */
const at = (tone: { h: number; c: number }, l: number): Oklch => quantise(fitGamut({ l, c: tone.c, h: tone.h, alpha: 1 }))
/** A colour as its hex draws it, so contrast is measured on what's shown. */
const quantise = (colour: Oklch): Oklch => {
  const hex = toHex({ ...colour, alpha: 1 })
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
  return rgbToOklch([r, g, b])
}

const ratio = (x: number, y: number) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)

/**
 * The colour of `tone` from `from` (a lightness) toward `dir`'s end (0 or 1) that first has `target` contrast with the
 * ground and `floor` with every one of `grounds` (what else it's drawn on); the end itself where none does (the most
 * there is).
 */
function solve(tone: { h: number; c: number }, from: number, dir: -1 | 1, target: number, ground: Oklch, floor: number, grounds: Oklch[]): Oklch {
  const end = dir < 0 ? 0 : 1
  const [g, gs] = [luminance(ground), grounds.map(luminance)]
  const ok = (l: number) => {
    const y = luminance(at(tone, l))
    return ratio(y, g) >= target && gs.every((other) => ratio(y, other) >= floor)
  }
  if (ok(from)) return at(tone, from)
  if (!ok(end)) return at(tone, end)
  let [bad, good] = [from, end]
  // To a ten-thousandth of lightness: finer than a byte of any channel.
  for (let i = 0; i < 14; i++) {
    const mid = (bad + good) / 2
    if (ok(mid)) good = mid
    else bad = mid
  }
  return at(tone, good)
}

/**
 * Every window, status, machine and diff colour for a ground, an accent and a contrast: hex (#rrggbbaa where it's a
 * tint over what it's on). Throws on a colour it can't read.
 */
export function generateTheme(options: GenerateOptions): GeneratedTheme {
  const { appearance } = options
  const dark = appearance === 'dark'
  const side = dark ? 1 : 0
  const c = clampContrast(options.contrast)
  const dir: -1 | 1 = dark ? 1 : -1
  const ground = clampGround(read(options.bg, 'Background'), appearance)
  const out = {} as Record<GeneratedToken, Oklch>
  out['--superego-bg'] = quantise(ground)

  // Surfaces: steps of lightness off the ground, in its hue (Superego's cool grey where it has none).
  const grey = ground.c < 0.002 ? NEUTRAL : { h: ground.h, c: Math.max(ground.c, NEUTRAL.c) }
  const spread = along(SPREAD, c, dark)
  for (const [token, { step: steps, control }] of Object.entries(SURFACES) as [GeneratedToken, NonNullable<(typeof SURFACES)[GeneratedToken]>][]) {
    const step = steps[side]
    let l = ground.l + step * (control ? 1 : spread)
    if (dark && control) l = Math.min(l, control.darkMost)
    out[token] = step === 0 ? out['--superego-bg'] : at(grey, Math.min(1, Math.max(0, l)))
  }

  // The accent: as chosen (gamut-fitted), lifted a little in the dark; taken further from the ground until it's a mark.
  const chosen = read(options.accent, 'Accent')
  const accent = dark ? mixLab({ ...chosen, alpha: 1 }, { l: 1, c: 0, h: chosen.h, alpha: 1 }, LIFT_IN_DARK) : fitGamut({ ...chosen, alpha: 1 })
  const bg = out['--superego-bg']
  out['--superego-accent'] = solve(accent, accent.l, dir, along(MARK, c, dark), bg, MARK[0], [bg])
  out['--superego-status-working'] = out['--superego-accent']
  out['--superego-status-done'] = out['--superego-accent']
  // Your messages: a touch of the accent's colour on the ground (on what floats, in the dark), a step off its lightness
  // (BUBBLE); text is solved to read on it as on the ground (TEXT_GROUNDS).
  const under = dark ? out['--superego-raised'] : out['--superego-bg']
  const bubbleL = Math.min(1, Math.max(0, under.l + BUBBLE.step[side] * spread))
  out['--superego-bubble'] = quantise(fitGamut({ ...mixLab(under, out['--superego-accent'], BUBBLE.tint[side]), l: bubbleL }))

  // Text: a theme's hue (or the ground's, a touch of it), at its own contrast where that's above the floor.
  const hint = options.text ? read(options.text, 'Text') : undefined
  const textTone = hint ? { h: hint.h, c: Math.min(hint.c, 0.08) } : { h: grey.h, c: Math.min(grey.c, 0.03) * 0.5 }
  for (const [token, { anchors, on, tone, against }] of Object.entries(LEVELS) as [GeneratedToken, NonNullable<(typeof LEVELS)[GeneratedToken]>][]) {
    let target = along(anchors, c, dark)
    if (token === '--superego-text' && hint) {
      const own = contrastRatio(hint.alpha < 1 ? hint : quantise(hint), out['--superego-bg'])
      target = along([anchors[0], Math.max(anchors[0], own), anchors[2]], c, dark)
    }
    // Never more than the sheet's text has there (a theme's own text may be quieter than Superego's).
    if (token === '--superego-chrome-text') target = Math.min(target, contrastRatio(out['--superego-text'], out['--superego-chrome']))
    out[token] = solve(tone === 'text' ? textTone : grey, ground.l, dir, target, against ? out[against] : bg, anchors[0], on.map((g) => out[g]))
  }

  // Links: the theme's, else the accent, taken from the ground until they read as text.
  const link = options.link ? fitGamut({ ...read(options.link, 'Link'), alpha: 1 }) : out['--superego-accent']
  out['--superego-link'] = solve(link, link.l, dir, along(WORD, c, dark), bg, WORD[0], TEXT_GROUNDS.map((g) => out[g]))

  const hues: Hues = Object.fromEntries(Object.entries(options.palette ?? {}).flatMap(([name, colour]) => {
    if (!colour) return []
    const hue = fitGamut({ ...read(colour, `Palette ${name}`), alpha: 1 })
    return isHue(name as keyof Palette, hue) ? [[name, hue]] : []
  }))
  for (const [token, { colour, from, anchors, on }] of Object.entries(SEMANTIC) as [GeneratedToken, NonNullable<(typeof SEMANTIC)[GeneratedToken]>][]) {
    const preferred = from(hues) ?? read(colour[side], token)
    out[token] = solve(preferred, preferred.l, dir, along(anchors, c, dark), bg, anchors[0], on.map((g) => out[g]))
  }

  // Code: the theme's colours (or Superego's), each taken from the ground until it reads on the sheet and in wells.
  for (const role of SYNTAX_ROLES) {
    const token = `--superego-syntax-${role}` as GeneratedToken
    const given = options.syntax?.[role]
    const own = SYNTAX[role]
    if (!given && typeof own === 'string') { out[token] = out[own]; continue }
    const preferred = fitGamut({ ...read(given ?? (own as Pair<Color>)[side], `Code's ${role}`), alpha: 1 })
    out[token] = solve(preferred, preferred.l, dir, along(WORD, c, dark), bg, WORD[0], CODE_GROUNDS.map((g) => out[g]))
  }

  const hex = Object.fromEntries(Object.entries(out).map(([token, colour]) => [token, toHex(colour)])) as Record<GeneratedToken, string>

  // Text on the accent: the theme's, else white or the dark side's, whichever reads better.
  const darkOne = dark ? out['--superego-bg'] : out['--superego-text']
  const white: Oklch = { l: 1, c: 0, h: 0, alpha: 1 }
  hex['--superego-accent-text'] = options.accentText ?? (contrastRatio(darkOne, out['--superego-accent']) > contrastRatio(white, out['--superego-accent']) ? toHex(darkOne) : '#ffffff')

  for (const [token, { colour, from, alpha }] of Object.entries(TINTS) as [GeneratedToken, NonNullable<(typeof TINTS)[GeneratedToken]>][]) {
    const base = from?.(hues) ?? (colour ? read(colour[side], token) : out['--superego-text'])
    hex[token] = toHex({ ...base, alpha: Math.min(1, Math.round(alpha[side] * spread * 1000) / 1000) })
  }
  return hex
}

/** The contrast of a generated colour (#rrggbb or #rrggbbaa) with another: for checks and tests. */
export function contrastOf(colour: Color, ground: Color): number {
  return contrastRatio(read(colour, 'Colour'), read(ground, 'Ground'))
}
