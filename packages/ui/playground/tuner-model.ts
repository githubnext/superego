// The tuner's model (tuner.tsx): every token styles.css declares on :root, read from the file itself, each as light and
// dark; the values hard-coded in styles.css and app.css that no token names yet (durations, radii, font sizes, border
// widths, control heights), grouped by value; the CSS that draws both sides with what's been changed; which rules each
// token reaches; and the changes written back as a patch for the files that hold them.
import stylesCss from '../src/styles.css?raw'
import appCss from '../../app/src/renderer/app.css?raw'
import superegoTs from '../src/themes/superego.ts?raw'
import deriveTs from '../src/themes/derive.ts?raw'
import { colourTokens } from '../src/tokens.ts'
import { GENERATED_TOKENS } from '../src/themes/derive.ts'
import { contrastRatio, parseColour, toHex } from '../src/themes/oklch.ts'

export type Side = 'light' | 'dark'
export const SIDES: readonly Side[] = ['light', 'dark']

export const FILES = {
  'packages/ui/src/styles.css': stylesCss,
  'packages/app/src/renderer/app.css': appCss,
} as const
export type CssFile = keyof typeof FILES
const STYLES: CssFile = 'packages/ui/src/styles.css'
const SUPEREGO_TS = 'packages/ui/src/themes/superego.ts'
const DERIVE_TS = 'packages/ui/src/themes/derive.ts'

// ── Reading CSS ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `css` with its comments blanked out, every offset kept. */
const blank = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))

/** The index of the parenthesis closing the one at `open`. */
function closing(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i
  }
  return text.length
}

/** `text` split at its commas outside parentheses. */
export function splitTop(text: string): string[] {
  const parts: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === ',' && depth === 0) { parts.push(text.slice(from, i)); from = i + 1 }
  }
  parts.push(text.slice(from))
  return parts.map((p) => p.trim())
}

/** `value` as drawn on one side: every light-dark(a, b) in it, however deep, as its `a` or its `b`. */
export function forSide(value: string, side: Side): string {
  let out = ''
  let at = 0
  for (;;) {
    const start = value.indexOf('light-dark(', at)
    if (start < 0) return out + value.slice(at)
    const end = closing(value, start + 'light-dark'.length)
    const [light = '', dark = ''] = splitTop(value.slice(start + 'light-dark('.length, end))
    out += value.slice(at, start) + forSide(side === 'light' ? light : dark, side)
    at = end + 1
  }
}

// ── Tokens ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Kind = 'colour' | 'shadow' | 'length' | 'type' | 'number' | 'duration' | 'font' | 'text'
export type Token = {
  name: string
  /** As styles.css declares it. */
  declared: string
  original: Record<Side, string>
  /** Whether light and dark differ (a light-dark() in it): each side is set apart. */
  paired: boolean
  kind: Kind
  group: string
  role?: string
  /** Its line in styles.css (0-based). */
  line: number
  /** Written by `theme:css` from derive.ts: changed there, not in styles.css. */
  generated: boolean
}

const ROLES: Record<string, string> = Object.assign({}, ...Object.values(colourTokens))
const COLOUR_GROUP: Record<string, string> = Object.fromEntries(Object.entries(colourTokens).flatMap(([group, tokens]) => Object.keys(tokens).map((t) => [t, group])))
const GROUP_TITLES: Record<string, string> = { app: 'Window colours', status: 'Status', machine: 'Machines', diff: 'Diffs', syntax: 'Code', terminal: 'Terminal' }
export const GROUP_ORDER = ['Window colours', 'Edges, shadows & glass', 'Status', 'Machines', 'Diffs', 'Code', 'Terminal', 'Type', 'Fonts', 'Radii', 'Spacing', 'Motion', 'Layout', 'Other']
const GENERATED = new Set<string>(GENERATED_TOKENS)

function classify(name: string): { kind: Kind; group: string } {
  if (/^--superego-(font|mono)(-fallback)?$/.test(name)) return { kind: 'font', group: 'Fonts' }
  if (/^--superego-text-(xs|sm|ui|body|mono|title)$/.test(name)) return { kind: 'type', group: 'Type' }
  if (/^--superego-(text-size|text-device|leading-[a-z]+)$/.test(name)) return { kind: 'number', group: 'Type' }
  if (/^--superego-text-/.test(name)) return { kind: 'text', group: 'Type' }
  if (/^--superego-(window-)?radius(-xs|-sm|-lg|-xl)?$/.test(name)) return { kind: 'length', group: 'Radii' }
  if (/^--superego-space-\d$/.test(name)) return { kind: 'length', group: 'Spacing' }
  if (/^--superego-duration(-fast|-slow)?$/.test(name)) return { kind: 'duration', group: 'Motion' }
  if (/^--superego-(column|sidebar|titlebar)$/.test(name)) return { kind: 'length', group: 'Layout' }
  if (/^--superego-(card-edge|control-edge|segment-edge|glass-edge|region-ring|focus|shadow-float|shadow-modal)$/.test(name)) return { kind: 'shadow', group: 'Edges, shadows & glass' }
  if (/glass/.test(name)) return { kind: name.endsWith('blur') ? 'text' : 'colour', group: 'Edges, shadows & glass' }
  const colourGroup = COLOUR_GROUP[name]
  if (colourGroup) return { kind: 'colour', group: GROUP_TITLES[colourGroup] ?? colourGroup }
  return { kind: 'text', group: 'Other' }
}

/** Every token styles.css declares on :root, in its order. */
export const TOKENS: readonly Token[] = (() => {
  const lines = stylesCss.split('\n')
  const start = lines.findIndex((l) => l.startsWith(':root {'))
  const tokens: Token[] = []
  for (let i = start + 1; i < lines.length && lines[i] !== '}'; i++) {
    const m = /^\s*(--superego-[\w-]+)\s*:\s*(.*?);\s*(\/\*.*)?$/.exec(lines[i]!)
    if (!m) continue
    const [, name, declared] = m as unknown as [string, string, string]
    const original = { light: forSide(declared, 'light'), dark: forSide(declared, 'dark') }
    tokens.push({ name, declared, original, paired: original.light !== original.dark, ...classify(name), ...(ROLES[name] ? { role: ROLES[name] } : {}), line: i, generated: GENERATED.has(name) })
  }
  return tokens
})()
export const TOKEN = new Map(TOKENS.map((t) => [t.name, t]))

/** What's been changed: per token, per side. A token that isn't paired keeps both sides alike. */
export type TokenValues = Record<string, Partial<Record<Side, string>>>
/** Per literal group (`Literal.key`): its new value. */
export type LiteralValues = Record<string, string>

export const valueOf = (token: Token, side: Side, values: TokenValues) => values[token.name]?.[side] ?? token.original[side]
export const isChanged = (token: Token, values: TokenValues) => SIDES.some((s) => (values[token.name]?.[s] ?? token.original[s]) !== token.original[s])

/** A value's pieces: each colour whole, and the words, numbers and punctuation between. */
const PIECE = /color-mix\((?:[^()]|\([^()]*\))*\)|(?:rgba?|hsla?|oklch|oklab|color)\([^()]*\)|#[0-9a-f]{3,8}\b|[^\s,()]+|[\s,()]+/gi
const COLOURISH = /^((color-mix|rgba?|hsla?|oklch|oklab|color)\(|#)|^(transparent|white|black|currentcolor)$/i

/**
 * Light and dark as one value: light-dark() around each colour where they differ, as styles.css writes a shadow. None
 * where they differ in more than colours (a shadow's offsets, say): CSS can't say that in one declaration.
 */
export function merge(light: string, dark: string): string | undefined {
  if (light === dark) return light
  const [a, b] = [light.match(PIECE) ?? [], dark.match(PIECE) ?? []]
  if (a.length !== b.length) return undefined
  let out = ''
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) out += a[i]
    else if (COLOURISH.test(a[i]!) && COLOURISH.test(b[i]!)) out += `light-dark(${a[i]}, ${b[i]})`
    else return undefined
  }
  return out
}

/** The declaration as it'd be written; none where light and dark can't be one (`merge`). */
export const declaration = (token: Token, values: TokenValues) => merge(valueOf(token, 'light', values), valueOf(token, 'dark', values))

/** The CSS for both sides: each token as that side draws it, declared on the side's root so var()s resolve there. */
export function sidesCss(values: TokenValues): string {
  return SIDES.map((side) => `[data-tuner-side="${side}"] {\n  color-scheme: ${side};\n${TOKENS.map((t) => `  ${t.name}: ${valueOf(t, side, values)};`).join('\n')}\n}`).join('\n')
}

/** Tokens whose value uses `name`, and theirs, and so on: everything that changes with it. */
export const dependents: (name: string) => string[] = (() => {
  const users = new Map<string, Set<string>>()
  for (const token of TOKENS) {
    for (const [, used] of token.declared.matchAll(/var\((--superego-[\w-]+)/g)) {
      if (!users.has(used!)) users.set(used!, new Set())
      users.get(used!)!.add(token.name)
    }
  }
  return (name: string) => {
    const seen = new Set([name])
    const walk = (n: string) => { for (const u of users.get(n) ?? []) if (!seen.has(u)) { seen.add(u); walk(u) } }
    walk(name)
    return [...seen]
  }
})()

// ── Rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Rule = { file: CssFile; selector: string; body: string; bodyStart: number; uses: Set<string> }

function parseRules(file: CssFile): Rule[] {
  const text = blank(FILES[file])
  const rules: Rule[] = []
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1]!.trim()
    if (!selector || selector.startsWith('@')) continue
    rules.push({ file, selector, body: m[2]!, bodyStart: m.index + m[1]!.length + 1, uses: new Set([...m[2]!.matchAll(/var\((--superego-[\w-]+)/g)].map((u) => u[1]!)) })
  }
  return rules
}
export const RULES: readonly Rule[] = [...parseRules(STYLES), ...parseRules('packages/app/src/renderer/app.css')]

/** The rules a token reaches: those that use it, or a token that's made of it. */
export function rulesOf(name: string): Rule[] {
  const reach = dependents(name)
  return RULES.filter((r) => r.selector !== ':root' && reach.some((t) => r.uses.has(t)))
}

/**
 * A selector loosened to what it styles in any state: its hover, focus, open and data-/aria- states dropped, so a rule
 * for a highlighted menu item finds every menu item. `state`: whether it was loosened (it draws in some state only).
 */
export function loosen(selector: string): { selector: string; state: boolean }[] {
  return splitTop(selector).map((part) => {
    const loose = part
      .replace(/::?(before|after|placeholder|marker|selection|backdrop|-webkit-[\w-]+)/g, '')
      .replace(/:(hover|active|focus-visible|focus-within|focus|disabled|enabled|checked|visited|empty|open|placeholder-shown|first-child|last-child|only-child)(?![\w-])/g, '')
      .replace(/\[(data|aria)-[^\]]*\]/g, '')
      .replace(/:(not|is|where|has)\(\s*\)/g, '')
      .trim()
    return { selector: loose, state: loose !== part.replace(/::?(before|after|placeholder|marker)/g, '').trim() }
  }).filter((p) => p.selector)
}
/** Selectors that style the whole page: what they set, everything inherits. */
export const WHOLE = new Set(['html', 'body', ':root', '*'])

// ── Literals: values no token names ─────────────────────────────────────────────────────────────────────────────────

type LiteralKind = { id: string; title: string; unit: string; prop: RegExp; value: RegExp; min: number; max: number; step: number; keep?(n: number, after: string): boolean }
export const LITERAL_KINDS: readonly LiteralKind[] = [
  { id: 'duration', title: 'Durations', unit: 's', prop: /^(transition|animation)(-duration|-delay)?$/, value: /(?<![\w.#-])(\d*\.?\d+)(ms|s)\b/g, min: 0, max: 1, step: 0.01 },
  { id: 'radius', title: 'Corner radii (hard-coded)', unit: 'px', prop: /^border(-(top|bottom)-(left|right))?-radius$/, value: /(?<![\w.#-])(\d*\.?\d+)(px)\b/g, min: 0, max: 40, step: 0.5, keep: (n) => n < 900 },
  { id: 'font', title: 'Font sizes (hard-coded)', unit: 'px', prop: /^font(-size)?$/, value: /(?<![\w.#/-])(\d*\.?\d+)(px)\b/g, min: 8, max: 32, step: 0.5, keep: (n) => n >= 8 },
  { id: 'border', title: 'Border widths', unit: 'px', prop: /^(border(-(top|right|bottom|left))?|outline)$/, value: /(?<![\w.#-])(\d*\.?\d+)(px)(?=\s+(solid|dashed|dotted))/g, min: 0, max: 4, step: 0.5 },
  { id: 'height', title: 'Control heights', unit: 'px', prop: /^(min-)?height$/, value: /^\s*(\d*\.?\d+)(px)\s*$/g, min: 12, max: 60, step: 1, keep: (n) => n >= 16 && n <= 44 },
]

export type Occurrence = { file: CssFile; start: number; end: number; rule: Rule }
export type Literal = { key: string; kind: LiteralKind; literal: string; scaled: boolean; occurrences: Occurrence[] }

/** Every hard-coded value of each kind, grouped by value: the most used first. */
export const LITERALS: readonly Literal[] = (() => {
  const groups = new Map<string, Literal>()
  for (const rule of RULES) {
    if (rule.selector === ':root' || /^(from|to|\d+%)$/.test(rule.selector)) continue
    for (const d of rule.body.matchAll(/([a-z-]+)\s*:\s*([^;]+)/g)) {
      const [, prop, value] = d as unknown as [string, string, string]
      const valueStart = rule.bodyStart + d.index + d[0].length - value.length
      for (const kind of LITERAL_KINDS) {
        if (!kind.prop.test(prop)) continue
        for (const v of value.matchAll(new RegExp(kind.value.source, 'g'))) {
          const n = Number(v[1])
          const after = value.slice(v.index + v[0].length)
          if (kind.keep && !kind.keep(n, after)) continue
          const literal = `${v[1]}${v[2]}`
          const scaled = kind.id === 'font' && /^\s*\*\s*var\(--superego-text-(scale|size)\)/.test(after)
          const key = `${kind.id}|${literal}${scaled ? '|scaled' : ''}`
          if (!groups.has(key)) groups.set(key, { key, kind, literal, scaled, occurrences: [] })
          const start = valueStart + v.index + v[0].indexOf(literal)
          groups.get(key)!.occurrences.push({ file: rule.file, start, end: start + literal.length, rule })
        }
      }
    }
  }
  return [...groups.values()].sort((a, b) => LITERAL_KINDS.indexOf(a.kind) - LITERAL_KINDS.indexOf(b.kind) || b.occurrences.length - a.occurrences.length)
})()

/** `literal`'s number, in its kind's unit (ms as s). */
export function literalNumber(literal: string): number {
  const n = parseFloat(literal)
  return literal.endsWith('ms') ? n / 1000 : n
}
/** A number written as `like` was: in ms where it was, else the kind's unit, with no leading zero where it had none. */
export function literalText(n: number, like: string, unit: string): string {
  if (like.endsWith('ms')) return `${Math.round(n * 1000)}ms`
  const text = String(Math.round(n * 1000) / 1000)
  return `${like.startsWith('.') ? text.replace(/^0\./, '.') : text}${unit}`
}

/** The stylesheets with the changed literals written in. */
export function rewritten(literals: LiteralValues): Record<CssFile, string> {
  const out = { ...FILES } as Record<CssFile, string>
  for (const file of Object.keys(FILES) as CssFile[]) {
    const edits = LITERALS.flatMap((l) => literals[l.key] !== undefined && literals[l.key] !== l.literal ? l.occurrences.filter((o) => o.file === file).map((o) => ({ ...o, text: literals[l.key]! })) : [])
      .sort((a, b) => b.start - a.start)
    let text = FILES[file] as string
    for (const edit of edits) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end)
    out[file] = text
  }
  return out
}

// ── Numbers in values ───────────────────────────────────────────────────────────────────────────────────────────────

/** How a kind of token is set on a slider: its number read from a value and written back like the original, the slider's range around the original, its unit. */
type Scale = { read(value: string): number | undefined; write(n: number, like: string): string; range(base: number): [min: number, max: number, step: number]; unit: string }
const number = (pattern: RegExp, by = (m: RegExpExecArray) => Number(m[1])) => (value: string) => { const m = pattern.exec(value.trim()); return m ? by(m) : undefined }
export const SCALES: Partial<Record<Kind, Scale>> = {
  type: { read: number(/^calc\((\d*\.?\d+)px \* var\(--superego-text-scale\)\)$/), write: (n) => `calc(${n}px * var(--superego-text-scale))`, range: () => [8, 36, 0.5], unit: 'px' },
  length: { read: number(/^(-?\d*\.?\d+)px$/), write: (n) => `${n}px`, range: (base) => [0, Math.max(32, Math.ceil(base * 2)), 1], unit: 'px' },
  duration: { read: number(/^\d*\.?\d+m?s$/, (m) => literalNumber(m[0])), write: (n, like) => literalText(n, like, 's'), range: () => [0, 1, 0.01], unit: 's' },
  number: { read: number(/^(\d*\.?\d+)$/), write: String, range: (base) => [Math.min(0.8, base), Math.max(2, base * 1.6), 0.01], unit: '' },
}

/** A colour's #rrggbb for a picker, and its alpha (0–1) to keep. */
export function hexOf(value: string): { hex: string; alpha: number } | undefined {
  const colour = parseColour(value)
  if (!colour) return undefined
  return { hex: toHex({ ...colour, alpha: 1 }), alpha: colour.alpha }
}
/** #rrggbb at `alpha`: #rrggbbaa below 1. */
export const withAlpha = (hex: string, alpha: number) => alpha >= 1 ? hex : `${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`

// ── Writing it back ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A unified diff (git apply's) of `before` to `after`, which have the same lines but for some changed in place. */
export function unifiedDiff(path: string, before: string, after: string): string {
  const [a, b] = [before.split('\n'), after.split('\n')]
  const changed = a.map((line, i) => line !== b[i] ? i : -1).filter((i) => i >= 0)
  if (!changed.length) return ''
  const hunks: [number, number][] = []
  for (const i of changed) {
    const [from, to] = [Math.max(0, i - 3), Math.min(a.length - (a.at(-1) === '' ? 1 : 0), i + 4)]
    const last = hunks.at(-1)
    if (last && from <= last[1]) last[1] = to
    else hunks.push([from, to])
  }
  let out = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`
  for (const [from, to] of hunks) {
    out += `@@ -${from + 1},${to - from} +${from + 1},${to - from} @@\n`
    for (let i = from; i < to; i++) out += a[i] === b[i] ? ` ${a[i]}\n` : `-${a[i]}\n+${b[i]}\n`
  }
  return out
}

/** Lines of `text` with `edit` applied to the first matching `find`; a note when none does. */
function editLine(lines: string[], find: (line: string) => boolean, edit: (line: string) => string): boolean {
  const i = lines.findIndex(find)
  if (i < 0) return false
  lines[i] = edit(lines[i]!)
  return true
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places
/** The `i`th of the bracketed pair after `key:` in `line` (the first pair, without a key), replaced. */
function setPair(line: string, i: 0 | 1, value: string, key?: string): string {
  return line.replace(new RegExp(`(${key ? `${key}:\\s*` : ''}\\[)([^\\]]*)(\\])`), (_, open: string, inner: string, close: string) => {
    const parts = splitTop(inner)
    parts[i] = value
    return `${open}${parts.join(', ')}${close}`
  })
}

export type Export = { patch: string; css: string; notes: string[]; count: number }

/** The changes as a patch for the files that hold them, as CSS variables, and notes on what a patch can't say. */
export function exportChanges(values: TokenValues, literals: LiteralValues): Export {
  const changed = TOKENS.filter((t) => isChanged(t, values))
  const notes: string[] = []
  // styles.css: the hand-written tokens, and the literals; the generated ones are theme:css's to write.
  const files = rewritten(literals)
  const styles = files[STYLES].split('\n')
  const superego = superegoTs.split('\n')
  const derive = deriveTs.split('\n')
  for (const token of changed) {
    const declared = declaration(token, values)
    if (declared === undefined) {
      notes.push(`${token.name}: light and dark differ in more than colours, which one declaration can't say (light: ${valueOf(token, 'light', values)}; dark: ${valueOf(token, 'dark', values)})`)
      continue
    }
    if (!token.generated) {
      styles[token.line] = styles[token.line]!.replace(/^(\s*--superego-[\w-]+\s*:\s*)(.*?)(;\s*(\/\*.*)?)$/, (_, a: string, _v: string, c: string) => `${a}${declared}${c}`)
    }
    if (token.name.startsWith('--superego-terminal-')) {
      const pair = `['${valueOf(token, 'light', values)}', '${valueOf(token, 'dark', values)}']`
      if (!editLine(superego, (l) => l.includes(`'${token.name}':`), (l) => l.replace(/(:\s*)(\[.*\]|same\(.*\))(,?)$/, `$1${pair}$3`))) notes.push(`${token.name}: not found in superego.ts's DEFAULTS`)
    }
    if (token.generated) notes.push(...generatorEdit(token, values, derive, superego))
  }
  const patch = [
    unifiedDiff(STYLES, FILES[STYLES], styles.join('\n')),
    unifiedDiff('packages/app/src/renderer/app.css', FILES['packages/app/src/renderer/app.css'], files['packages/app/src/renderer/app.css']),
    unifiedDiff(SUPEREGO_TS, superegoTs, superego.join('\n')),
    unifiedDiff(DERIVE_TS, deriveTs, derive.join('\n')),
  ].filter(Boolean).join('')
  if (changed.some((t) => t.generated)) notes.unshift('Generated colours change in derive.ts (below); then `pnpm --filter @superegotools/ui theme:css` writes styles.css. The generator still solves each for contrast, so check the result.')
  const css = changed.length || Object.keys(literals).length
    ? `:root {\n${changed.map((t) => [t, declaration(t, values)] as const).filter(([, d]) => d !== undefined).map(([t, d]) => `  ${t.name}: ${d};`).join('\n')}\n}\n${LITERALS.filter((l) => literals[l.key] !== undefined && literals[l.key] !== l.literal)
      .map((l) => `/* ${l.kind.title}: ${l.literal}${l.scaled ? ' (× text scale)' : ''} → ${literals[l.key]} at ${l.occurrences.length} places (no token: in the patch) */`).join('\n')}`
    : ''
  return { patch, css, notes, count: changed.length + LITERALS.filter((l) => literals[l.key] !== undefined && literals[l.key] !== l.literal).length }
}

/** A generated token's change, as the generator's input that makes it (derive.ts, superego.ts); notes for what has none. */
function generatorEdit(token: Token, values: TokenValues, derive: string[], superego: string[]): string[] {
  const notes: string[] = []
  const sides = SIDES.filter((s) => valueOf(token, s, values) !== token.original[s])
  const ground = (side: Side) => parseColour(valueOf(TOKEN.get('--superego-bg')!, side, values))
  for (const side of sides) {
    const i = side === 'light' ? 0 : 1
    const value = valueOf(token, side, values)
    const colour = parseColour(value)
    const said = `${token.name} (${side}) → ${value}`
    if (!colour) { notes.push(`${said}: not a colour the generator can take; set by hand`); continue }
    if (token.name === '--superego-bg') {
      editLine(derive, (l) => l.includes('SUPEREGO_GROUNDS: Pair<Color> ='), (l) => setPair(l, i, `'${toHex({ ...colour, alpha: 1 })}'`))
      continue
    }
    if (token.name === '--superego-accent') {
      if (side === 'light') editLine(superego, (l) => l.startsWith('export const DEFAULT_ACCENT'), () => `export const DEFAULT_ACCENT = '${toHex({ ...colour, alpha: 1 })}'`)
      else notes.push(`${said}: the dark accent is the light one lifted (derive.ts's LIFT_IN_DARK); change that, or the light accent`)
      continue
    }
    const line = derive.findIndex((l) => l.includes(`'${token.name}': {`))
    const text = line >= 0 ? derive[line]! : ''
    const g = ground(side)
    if (text.includes('step:') && g) {
      derive[line] = setPair(text, i, String(round(colour.l - g.l, 3)), 'step')
    } else if (text.includes('anchors:') && text.includes('tone:') && g) {
      const against = /against: '([^']+)'/.exec(text)?.[1]
      const base = against ? parseColour(valueOf(TOKEN.get(against)!, side, values)) ?? g : g
      const ratio = round(contrastRatio(colour, base), 2)
      derive[line] = text.replace(/anchors: \[([^,\[]+), (\[[^\]]+\]|[^,]+), /, (_, low: string, mid: string) => {
        const pair = mid.startsWith('[') ? splitTop(mid.slice(1, -1)) : [mid, mid]
        pair[i] = String(ratio)
        return `anchors: [${low}, [${pair.join(', ')}], `
      })
    } else if (text.includes('colour:') && text.includes('anchors:')) {
      derive[line] = setPair(text, i, `'${toHex({ ...colour, alpha: 1 })}'`, 'colour')
    } else if (text.includes('alpha:')) {
      let next = setPair(text, i, String(round(colour.alpha, 3)), 'alpha')
      if (next.includes('colour:')) next = setPair(next, i, `'${toHex({ ...colour, alpha: 1 })}'`, 'colour')
      derive[line] = next
    } else if (token.name.startsWith('--superego-syntax-')) {
      const role = token.name.slice('--superego-syntax-'.length)
      const at = derive.findIndex((l) => new RegExp(`^\\s+${role}: \\[`).test(l))
      if (at >= 0) derive[at] = setPair(derive[at]!, i, `'${toHex({ ...colour, alpha: 1 })}'`)
      else notes.push(`${said}: code's ${role} is another token's colour (derive.ts's SYNTAX); change that one`)
    } else {
      notes.push(`${said}: derived from others in derive.ts (generateTheme), no input of its own`)
    }
  }
  return notes
}
