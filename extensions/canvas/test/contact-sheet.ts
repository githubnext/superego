// A contact sheet of random canvases, laid out by the model as it was (a git ref) beside the model now, to judge by eye,
// and the fuzz score of each over many seeds. Run from the repo:
//   node extensions/canvas/test/contact-sheet.ts [--out dir] [--ref main] [--seeds 1-12] [--score 300] [--theme light,dark] [--panel 620x440] [--cols 2] [--also ref,dir]
// Writes <out>/contact-<theme>.png (and .html), and prints the score table (also <out>/scores.json). Needs Playwright's
// headless Chromium (~/.cache/ms-playwright) for the PNG.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as nowEdges from '../src/edges.ts'
import * as nowModel from '../src/model.ts'
import { boxes, headRect, LABEL_ROOM, play, score, story, summary, type Model } from './fuzz.ts'

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback }
const out = resolve(arg('out', join(tmpdir(), 'canvas-contact')))
const ref = arg('ref', 'main')
const [lo, hi] = arg('seeds', '1-12').split('-').map(Number) as [number, number]
const scoreN = Number(arg('score', '300'))
const themes = arg('theme', 'light,dark').split(',')
mkdirSync(out, { recursive: true })

/** The model at `ref` (a git ref, or a folder with model.ts, shared.ts, and optionally edges.ts), in a folder of its own. */
async function modelAt(ref: string): Promise<Model> {
  if (existsSync(join(ref, 'model.ts'))) {
    const m = await import(pathToFileURL(resolve(ref, 'model.ts')).href)
    const e = existsSync(join(ref, 'edges.ts')) ? await import(pathToFileURL(resolve(ref, 'edges.ts')).href) : {}
    return { ...m, ...e } as Model
  }
  const dir = join(tmpdir(), `canvas-model-${ref.replace(/\W/g, '_')}-${process.pid}`)
  mkdirSync(dir, { recursive: true })
  const show = (f: string) => execFileSync('git', ['show', `${ref}:extensions/canvas/src/${f}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  for (const f of ['model.ts', 'shared.ts']) writeFileSync(join(dir, f), show(f))
  let hasEdges = false
  try {
    writeFileSync(join(dir, 'edges.ts'), show('edges.ts'))
    hasEdges = true
  } catch { /* old ref before edges.ts split */ }
  const m = await import(pathToFileURL(join(dir, 'model.ts')).href)
  const e = hasEdges ? await import(pathToFileURL(join(dir, 'edges.ts')).href) : {}
  return { ...m, ...e } as Model
}

// Before (`--ref`), and after: the model now. `--also a,b` scores other versions too (refs or folders), in the table only.
const also = arg('also', '').split(',').filter(Boolean)
const now: Model = { ...nowModel, ...nowEdges }
const models: [string, Model][] = [[`before (${ref})`, await modelAt(ref)], ['after', now]]
const scored: [string, Model][] = [models[0]!, ...await Promise.all(also.map(async (r) => [r, await modelAt(r)] as [string, Model])), models[1]!]

// ── Scores ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const table: Record<string, ReturnType<typeof summary>> = {}
for (const [name, m] of scored) {
  const scores = []
  const t = performance.now()
  for (let seed = 1; seed <= scoreN; seed++) scores.push(score(m, play(m, story(seed))).score)
  table[name] = { ...summary(scores), ms: Math.round(performance.now() - t) } as ReturnType<typeof summary>
}
const cols = Object.keys(Object.values(table)[0]!)
const md = [`| | ${cols.join(' | ')} |`, `|---|${cols.map(() => '---:').join('|')}|`, ...Object.entries(table).map(([k, v]) => `| ${k} | ${cols.map((c) => (v as Record<string, number>)[c]).join(' | ')} |`)].join('\n')
console.log(md)
writeFileSync(join(out, 'scores.json'), JSON.stringify(table, null, 2))
writeFileSync(join(out, 'scores.md'), md + '\n')

// ── The sheet ────────────────────────────────────────────────────────────────────────────────────────────────────────
const [pw, ph] = arg('panel', '620x440').split('x').map(Number) as [number, number]
const PANEL = { w: pw, h: ph }
const COLS = Number(arg('cols', '2'))
const palette = {
  light: { bg: '#f6f5f2', paper: '#ffffff', ink: '#1d1f23', muted: '#7a7d85', line: '#dcdad5', sticky: '#fff3b0', prompt: '#e3ecff', bad: '#e5484d', hue: 62 },
  dark: { bg: '#18191b', paper: '#26282c', ink: '#e8e8ea', muted: '#8d9099', line: '#34363b', sticky: '#5a4f1c', prompt: '#2b3550', bad: '#ff6369', hue: 32 },
}

function panel(m: Model, seed: number, theme: keyof typeof palette) {
  const c = palette[theme]
  const played = play(m, story(seed))
  const { a, edges, score: s, bad } = score(m, played)
  const all = boxes(a).map((b) => b.rect)
  const pad = 400
  const b = all.reduce((acc, r) => ({ x0: Math.min(acc.x0, r.x), y0: Math.min(acc.y0, r.y), x1: Math.max(acc.x1, r.x + r.w), y1: Math.max(acc.y1, r.y + r.h) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity })
  const vb = { x: b.x0 - pad, y: b.y0 - pad, w: b.x1 - b.x0 + 2 * pad, h: b.y1 - b.y0 + 2 * pad }
  const z = Math.min(PANEL.w / vb.w, PANEL.h / vb.h)
  const hot = new Set(bad.overlaps.flat())
  const parts: string[] = []
  for (const h of a.heads) {
    const r = headRect(h)
    parts.push(`<text x="${h.x}" y="${h.y + r.h * 0.8}" font-size="${37.5}" fill="${c.muted}" font-family="system-ui"><tspan fill="${c.ink}" font-weight="600">${h.round.n ? `Round ${h.round.n}` : 'Brief'}</tspan> ${h.round.kind}</text>`)
    if (hot.has(`h:${h.round.id}`)) parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="${c.bad}" stroke-width="3" vector-effect="non-scaling-stroke"/>`)
  }
  for (const i of a.items) {
    const r = i.rect
    const red = hot.has(i.key) ? ` stroke="${c.bad}" stroke-width="3" vector-effect="non-scaling-stroke"` : ` stroke="${c.line}" stroke-width="1" vector-effect="non-scaling-stroke"`
    if (i.kind === 'frame') {
      const hue = (i.round.n * 47 + (i.frame.kind === 'image' ? 180 : 0)) % 360
      const fill = theme === 'light' ? `hsl(${hue} 45% 84%)` : `hsl(${hue} 30% 30%)`
      parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="8" fill="${fill}"${red}/>`)
      parts.push(`<rect x="${r.x}" y="${r.y - LABEL_ROOM}" width="${Math.min(r.w * 0.5, 600)}" height="${LABEL_ROOM * 0.6}" fill="${c.muted}" opacity=".35"/>`)
      if (i.frame.pick === 'chosen') parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="8" fill="none" stroke="#f2551d" stroke-width="2" vector-effect="non-scaling-stroke"/>`)
    } else {
      const fill = i.kind === 'ask' ? c.sticky : i.kind === 'prompt' ? c.prompt : c.paper
      parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${i.kind === 'ask' ? 6 : 24}" fill="${fill}"${red}/>`)
      for (let y = r.y + 60; y < r.y + r.h - 40; y += 70) parts.push(`<rect x="${r.x + 50}" y="${y}" width="${(r.w - 100) * (0.6 + 0.4 * ((y * 7) % 10) / 10)}" height="22" rx="11" fill="${c.muted}" opacity=".25"/>`)
    }
  }
  const through = new Set(bad.through.map((t) => t.split(' → ')[0]))
  for (const e of edges) {
    const dot = (e as { dot?: [number, number] }).dot
    if (dot) { parts.push(`<circle cx="${dot[0]}" cy="${dot[1]}" r="${3.5 / z}" fill="${c.muted}"/>`); continue }
    const red = through.has(e.ids.join(','))
    parts.push(`<path d="${e.d}" fill="none" stroke="${red ? c.bad : c.muted}" stroke-opacity="${red ? 1 : 0.7}" stroke-width="${red ? 2 : 1.25}" vector-effect="non-scaling-stroke"/>`)
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PANEL.w}" height="${PANEL.h}" viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}" preserveAspectRatio="xMidYMid meet">${parts.join('')}</svg>`
  const note = `overlaps ${s.overlaps} · through ${s.through} · crossings ${s.crossings} · ragged ${s.ragged} · moved ${s.movedOnAdd}/${s.movedOnMove}`
  return { svg, note }
}

const chrome = (() => {
  const base = join(homedir(), '.cache/ms-playwright')
  const shell = readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort().at(-1)
  if (!shell) return undefined
  const sub = readdirSync(join(base, shell)).find((d) => d.startsWith('chrome-'))!
  return join(base, shell, sub, 'chrome-headless-shell')
})()

for (const theme of themes as (keyof typeof palette)[]) {
  const c = palette[theme]
  const seeds = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k)
  const cells = seeds.map((seed) => `<div class="pair">${models.map(([name, m]) => {
    const p = panel(m, seed, theme)
    return `<figure><figcaption><b>seed ${seed}</b> ${name}<br><span>${p.note}</span></figcaption>${p.svg}</figure>`
  }).join('')}</div>`)
  const html = `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 24px; background: ${c.bg}; color: ${c.ink}; font: 13px/1.4 system-ui, sans-serif; }
    .grid { display: grid; grid-template-columns: repeat(${COLS}, auto); gap: 28px 40px; }
    .pair { display: flex; gap: 12px; } figure { margin: 0; } figcaption { margin-bottom: 6px; } figcaption span { color: ${c.muted}; font-size: 12px; }
    svg { display: block; background: color-mix(in oklab, ${c.bg} 70%, ${c.paper}); border-radius: 10px; box-shadow: 0 0 0 1px ${c.line}; }
  </style><div class="grid">${cells.join('')}</div>`
  const file = join(out, `contact-${theme}.html`)
  writeFileSync(file, html)
  if (!chrome) { console.log(`No headless Chromium: open ${file}`); continue }
  const rows = Math.ceil(seeds.length / COLS)
  const size = [48 + COLS * (2 * PANEL.w + 12) + 40 * (COLS - 1), 48 + rows * (PANEL.h + 46 + 28)]
  execFileSync(chrome, ['--no-sandbox', '--hide-scrollbars', `--window-size=${size[0]},${size[1]}`, `--screenshot=${join(out, `contact-${theme}.png`)}`, pathToFileURL(file).href], { stdio: 'ignore', timeout: 60_000 })
  console.log(join(out, `contact-${theme}.png`))
}
