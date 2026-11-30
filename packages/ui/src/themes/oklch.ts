// Colour math for themes: reading the CSS colours a theme or a setting gives (hex, rgb(), hsl(), oklch(), oklab(),
// color(srgb | display-p3 …)), OKLCH and back, fitting a colour into sRGB by giving up chroma (never lightness or hue),
// and WCAG's contrast ratio. Pure, no DOM: the generator (derive.ts) and its tests run it anywhere.

/** A colour in OKLCH: lightness 0–1, chroma (0 to about .37), hue in degrees; `alpha` 0–1. */
export type Oklch = { l: number; c: number; h: number; alpha: number }
/** Gamma-encoded sRGB channels, 0–1. */
type Rgb = [r: number, g: number, b: number]

const toLinear = (c: number) => Math.abs(c) <= 0.04045 ? c / 12.92 : Math.sign(c) * ((Math.abs(c) + 0.055) / 1.055) ** 2.4
const toGamma = (c: number) => Math.abs(c) <= 0.0031308 ? c * 12.92 : Math.sign(c) * (1.055 * Math.abs(c) ** (1 / 2.4) - 0.055)

/** Linear sRGB to OKLab (Björn Ottosson's). */
function linearToOklab([r, g, b]: Rgb): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function oklabToLinear([L, a, b]: [number, number, number]): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

const fromLab = ([l, a, b]: [number, number, number], alpha: number): Oklch => {
  const c = Math.hypot(a, b)
  const h = c < 1e-6 ? 0 : (Math.atan2(b, a) * 180 / Math.PI + 360) % 360
  return { l, c, h, alpha }
}

/** Gamma-encoded sRGB channels (0–1) as OKLCH. */
export const rgbToOklch = (rgb: Rgb, alpha = 1): Oklch => fromLab(linearToOklab(rgb.map(toLinear) as Rgb), alpha)

/** OKLCH as gamma-encoded sRGB channels: out of 0–1 where the colour is out of gamut. */
export function oklchToRgb({ l, c, h }: Oklch): Rgb {
  const rad = h * Math.PI / 180
  return oklabToLinear([l, c * Math.cos(rad), c * Math.sin(rad)]).map(toGamma) as Rgb
}

/** Display P3's linear channels to linear sRGB's. */
const p3ToSrgbLinear = ([r, g, b]: Rgb): Rgb => [
  1.2249401 * r - 0.2249404 * g,
  -0.0420569 * r + 1.0420571 * g,
  -0.0196376 * r - 0.0786361 * g + 1.0982735 * b,
]

const EPSILON = 1e-4
const inGamut = (rgb: Rgb) => rgb.every((c) => c >= -EPSILON && c <= 1 + EPSILON)

/** `colour` brought into sRGB: its lightness and hue kept, its chroma as much as fits (CSS Color 4's way, simplified). */
export function fitGamut(colour: Oklch): Oklch {
  const l = Math.min(1, Math.max(0, colour.l))
  if (l >= 1 || l <= 0) return { ...colour, l, c: 0 }
  if (inGamut(oklchToRgb({ ...colour, l }))) return { ...colour, l }
  let [low, high] = [0, colour.c]
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2
    if (inGamut(oklchToRgb({ ...colour, l, c: mid }))) low = mid
    else high = mid
  }
  return { ...colour, l, c: low }
}

const byte = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 255)

/** OKLCH as #rrggbb (or #rrggbbaa with alpha), fitted into sRGB first. */
export function toHex(colour: Oklch): string {
  const hex = oklchToRgb(fitGamut(colour)).map((c) => byte(c).toString(16).padStart(2, '0')).join('')
  return `#${hex}${colour.alpha < 1 ? byte(colour.alpha).toString(16).padStart(2, '0') : ''}`
}

// ── Reading CSS colours ─────────────────────────────────────────────────────────────────────────────────────────────

/** A number, or a percentage of `scale`; NaN for `none` or anything else. */
function amount(token: string | undefined, scale: number): number {
  if (token === undefined || token === 'none') return token === 'none' ? 0 : NaN
  return token.endsWith('%') ? (parseFloat(token) / 100) * scale : Number(token)
}

/** A hue: degrees, or turns, radians or gradians. */
function hue(token: string | undefined): number {
  if (token === undefined) return NaN
  const n = parseFloat(token)
  if (token.endsWith('turn')) return n * 360
  if (token.endsWith('rad')) return n * 180 / Math.PI
  if (token.endsWith('grad')) return n * 0.9
  return token === 'none' ? 0 : n
}

/** HSL's channels as gamma-encoded sRGB. */
function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  return [0, 8, 4].map((n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))) as Rgb
}

/**
 * A CSS colour, as OKLCH: hex, rgb()/rgba(), hsl()/hsla(), oklch(), oklab(), color(srgb | srgb-linear | display-p3 …),
 * `transparent`, `white` and `black`. Undefined for any other (a name, var(), light-dark(), color-mix()).
 */
export function parseColour(value: string | undefined): Oklch | undefined {
  const text = value?.trim().toLowerCase()
  if (!text) return undefined
  if (text === 'transparent') return { l: 0, c: 0, h: 0, alpha: 0 }
  if (text === 'white') return { l: 1, c: 0, h: 0, alpha: 1 }
  if (text === 'black') return { l: 0, c: 0, h: 0, alpha: 1 }
  const hex = text.match(/^#([0-9a-f]{3,8})$/)?.[1]
  if (hex) {
    if (![3, 4, 6, 8].includes(hex.length)) return undefined
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex
    const at = (i: number) => parseInt(full.slice(i * 2, i * 2 + 2), 16) / 255
    return rgbToOklch([at(0), at(1), at(2)], full.length === 8 ? at(3) : 1)
  }
  const fn = text.match(/^([a-z-]+)\((.*)\)$/)
  if (!fn) return undefined
  const [, name, body] = fn as unknown as [string, string, string]
  const [main = '', slash] = body.split('/')
  const parts = main.trim().split(/[\s,]+/).filter(Boolean)
  // The alpha: after a slash, or a legacy rgba()/hsla()'s fourth, comma-separated.
  const legacy = /^(rgb|hsl)a?$/.test(name) && main.includes(',') && parts.length === 4
  const alpha = slash !== undefined ? amount(slash.trim(), 1) : legacy ? amount(parts.pop(), 1) : 1
  const valid = (...ns: number[]) => ns.every(Number.isFinite) && Number.isFinite(alpha)
  let result: Oklch | undefined
  switch (name) {
    case 'rgb': case 'rgba': {
      const [r, g, b] = parts.map((p) => amount(p, 255) / 255)
      if (parts.length === 3 && valid(r!, g!, b!)) result = rgbToOklch([r!, g!, b!], alpha)
      break
    }
    case 'hsl': case 'hsla': {
      const [h, s, l] = [hue(parts[0]), amount(parts[1]?.endsWith('%') ? parts[1] : `${parts[1]}%`, 1), amount(parts[2]?.endsWith('%') ? parts[2] : `${parts[2]}%`, 1)]
      if (parts.length === 3 && valid(h, s, l)) result = rgbToOklch(hslToRgb(((h % 360) + 360) % 360, s, l), alpha)
      break
    }
    case 'oklch': {
      const [l, c, h] = [amount(parts[0], 1), amount(parts[1], 0.4), hue(parts[2])]
      if (parts.length === 3 && valid(l, c, h)) result = { l, c: Math.max(0, c), h: ((h % 360) + 360) % 360, alpha }
      break
    }
    case 'oklab': {
      const [l, a, b] = [amount(parts[0], 1), amount(parts[1], 0.4), amount(parts[2], 0.4)]
      if (parts.length === 3 && valid(l, a, b)) result = fromLab([l, a, b], alpha)
      break
    }
    case 'color': {
      const [space, ...rest] = parts
      const [r, g, b] = rest.map((p) => amount(p, 1))
      if (rest.length !== 3 || !valid(r!, g!, b!)) break
      if (space === 'srgb') result = rgbToOklch([r!, g!, b!], alpha)
      else if (space === 'srgb-linear') result = fromLab(linearToOklab([r!, g!, b!]), alpha)
      else if (space === 'display-p3') result = fromLab(linearToOklab(p3ToSrgbLinear([r!, g!, b!].map(toLinear) as Rgb)), alpha)
      break
    }
  }
  return result && { ...result, alpha: Math.min(1, Math.max(0, result.alpha)) }
}

// ── Contrast ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** WCAG 2's relative luminance of an opaque colour, as drawn in sRGB (fitted into it, rounded to bytes). */
export function luminance(colour: Oklch): number {
  const [r, g, b] = oklchToRgb(fitGamut(colour)).map((c) => toLinear(byte(c) / 255)) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** `top` drawn over the opaque `base`: what a translucent colour looks like on it (mixed in sRGB, as browsers do). */
export function over(top: Oklch, base: Oklch): Oklch {
  if (top.alpha >= 1) return top
  const [t, b] = [oklchToRgb(fitGamut(top)), oklchToRgb(fitGamut(base))]
  return rgbToOklch([0, 1, 2].map((i) => t[i]! * top.alpha + b[i]! * (1 - top.alpha)) as Rgb)
}

/** WCAG 2's contrast ratio between two colours, 1–21: `a` drawn over `b` where it's translucent. */
export function contrastRatio(a: Oklch, b: Oklch): number {
  const [x, y] = [luminance(over(a, b)), luminance(b)].sort((m, n) => n - m) as [number, number]
  return (x + 0.05) / (y + 0.05)
}
