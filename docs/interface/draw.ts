// The diagrams of docs/interface.md: wireframes of the window, drawn here and written next to this file as SVG. Each is a
// display (the window), tiles in it (its parts), one marked (the accent: what the picture is about), and dashed ones
// for what may be there. Light and dark follow the reader's. Run `node docs/interface/draw.ts` after changing one.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

const STYLE = `<style>
  .display { fill: #eeeeee; stroke: #c9c9c9; }
  .tile { fill: #f7f7f7; stroke: #1b1b1b; vector-effect: non-scaling-stroke; }
  .soft { fill: #f7f7f7; stroke: #9a9a9a; vector-effect: non-scaling-stroke; }
  .focus { stroke: #007aff; stroke-width: 2; }
  .fill { fill: #dbe9fb; }
  .empty { fill: none; stroke: #9a9a9a; stroke-dasharray: 3 3; vector-effect: non-scaling-stroke; }
  .line { stroke: #b5b5b5; stroke-width: 2; stroke-linecap: round; }
  .bubble { fill: #dbe9fb; stroke: none; }
  .arrow { stroke: #1b1b1b; fill: none; vector-effect: non-scaling-stroke; }
  text { fill: #1b1b1b; font: 7px ui-monospace, "SF Mono", Menlo, monospace; text-anchor: middle; dominant-baseline: central; }
  text.small { font-size: 5.5px; fill: #6b6b6b; }
  text.mark { fill: #007aff; }
  text.big { font-size: 10px; font-weight: 600; }
  @media (prefers-color-scheme: dark) {
    .display { fill: #222222; stroke: #333333; }
    .tile, .soft { fill: #1b1b1b; stroke: #d8d8d8; }
    .soft { stroke: #6b6b6b; }
    .focus { stroke: #4ea1ff; }
    .fill, .bubble { fill: #1d3350; }
    .empty { stroke: #6b6b6b; }
    .line { stroke: #4a4a4a; }
    .arrow { stroke: #d8d8d8; }
    text { fill: #f7f7f7; }
    text.small { fill: #9a9a9a; }
    text.mark { fill: #4ea1ff; }
  }
</style>`

type Box = { x: number; y: number; w: number; h: number }
const r = (b: Box, cls = 'tile', rx = 2) => `<rect class="${cls}" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${rx}" />`
const t = (x: number, y: number, s: string, cls = '') => `<text${cls ? ` class="${cls}"` : ''} x="${x}" y="${y}">${s}</text>`
const mid = (b: Box, s: string, cls = '') => t(b.x + b.w / 2, b.y + b.h / 2, s, cls)
/** Lines of text, as short grey bars, from `y` down. */
const lines = (x: number, y: number, widths: number[], gap = 6) => widths.map((w, i) => `<line class="line" x1="${x}" y1="${y + i * gap}" x2="${x + w}" y2="${y + i * gap}" />`).join('')
const svg = (w: number, h: number, label: string, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">\n${STYLE}\n<rect class="display" x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="4" />\n${body}\n</svg>\n`
const write = (name: string, content: string) => writeFileSync(join(here, `${name}.svg`), content)

// ── The wide window: title bar, sidebar, thread, panes ─────────────────────────────────────────────────────────────
const W = 240, H = 150
const bar: Box = { x: 6, y: 6, w: 228, h: 11 }
const side: Box = { x: 6, y: 21, w: 56, h: 123 }
const main: Box = { x: 66, y: 21, w: 168, h: 123 }
/** The sidebar as quiet lines: a few projects, the foot at its end. */
const sideLines = (b: Box) => [lines(b.x + 5, b.y + 8, [30, 24, 34, 20, 28, 26], 8), `<line class="line" x1="${b.x + 5}" y1="${b.y + b.h - 16}" x2="${b.x + 30}" y2="${b.y + b.h - 16}" />`, `<line class="line" x1="${b.x + 5}" y1="${b.y + b.h - 8}" x2="${b.x + 24}" y2="${b.y + b.h - 8}" />`].join('')

/** The window as it is: the sidebar, the thread shown, its panes beside it. */
function anatomy() {
  const thread: Box = { ...main, w: 112 }
  const panes: Box = { x: 182, y: 21, w: 52, h: 123 }
  return svg(W, H, 'The window: a title bar across the top; the sidebar down the left; the thread; its panes beside it', [
    r(bar), t(120, bar.y + bar.h / 2, 'title bar'),
    r(side), mid(side, 'sidebar'),
    r(thread), mid(thread, 'thread'), t(thread.x + thread.w / 2, thread.y + thread.h / 2 + 10, 'the one shown', 'small'),
    r(panes), mid(panes, 'panes'),
  ].join(''))
}

/** One of the places views go in, marked in the window, the rest quiet. */
function place(which: 'titlebar' | 'header' | 'beside' | 'pane') {
  const beside: Box = { x: 182, y: 21, w: 52, h: 123 }
  const thread: Box = { ...main, w: which === 'beside' || which === 'pane' ? 112 : 168 }
  const parts = [r(bar, 'soft'), r(side, 'soft'), sideLines(side), r(thread, 'soft'), lines(thread.x + 10, thread.y + 50, [50, 70, 40, 60])]
  if (which === 'titlebar') parts.push(r({ x: 66, y: 8, w: 22, h: 7 }, 'tile focus', 1.5))
  if (which === 'header') parts.push(t(112, 11.5, 'thread title', 'small'), r({ x: 142, y: 8, w: 16, h: 7 }, 'tile focus', 1.5), r({ x: 161, y: 8, w: 12, h: 7 }, 'soft', 1.5))
  if (which === 'beside') parts.push(r(beside, 'tile focus'))
  if (which === 'pane') parts.push(r(beside, 'tile focus'), r({ ...beside, h: 9 }, 'tile focus'), t(beside.x + beside.w / 2, beside.y + 4.5, 'pane', 'small'))
  const labels: Record<typeof which, [number, number]> = {
    titlebar: [100, 32], header: [150, 32], beside: [beside.x + beside.w / 2, beside.y + beside.h / 2], pane: [beside.x + beside.w / 2, beside.y + beside.h / 2],
  }
  parts.push(t(...labels[which], which, 'mark big'))
  return svg(W, H, `The window with its ${which} marked`, parts.join(''))
}

/** A thread, its panes in columns beside it. */
function threadAndPanes() {
  const thread: Box = { x: 66, y: 21, w: 78, h: 123 }
  const p1: Box = { x: 148, y: 21, w: 42, h: 123 }
  const p2: Box = { x: 194, y: 21, w: 40, h: 123 }
  return svg(W, H, 'A thread, two panes in columns beside it', [
    r(bar, 'soft'), r(side, 'soft'), sideLines(side),
    r(thread, 'tile focus'), t(thread.x + thread.w / 2, thread.y + 8, 'thread', 'mark'),
    `<rect class="bubble" x="${thread.x + 36}" y="${thread.y + 20}" width="34" height="9" rx="3" />`,
    lines(thread.x + 6, thread.y + 40, [60, 52, 64, 34]),
    r({ x: thread.x + 5, y: thread.y + thread.h - 15, w: thread.w - 10, h: 10 }, 'tile', 4), t(thread.x + thread.w / 2, thread.y + thread.h - 10, 'composer', 'small'),
    r(p1), r({ ...p1, h: 9 }), t(p1.x + p1.w / 2, p1.y + 4.5, 'diff', 'small'), lines(p1.x + 5, p1.y + 18, [28, 22, 30, 18, 26]),
    r(p2), r({ ...p2, h: 9 }), t(p2.x + p2.w / 2, p2.y + 4.5, 'file', 'small'), lines(p2.x + 5, p2.y + 18, [24, 28, 16, 26]),
  ].join(''))
}

/** The sidebar from top to bottom: its head, Pinned, the projects, the inactive ones, its foot. */
function sidebar() {
  const sw = 210, sh = 190
  const col: Box = { x: 8, y: 8, w: 96, h: 174 }
  const left = (x: number, y: number, s: string, cls = 'small') => `<text class="${cls}" x="${x}" y="${y}" style="text-anchor: start">${s}</text>`
  const note = (y: number, s: string) => [`<line class="arrow" x1="${col.x + col.w + 4}" y1="${y}" x2="${col.x + col.w + 12}" y2="${y}" />`, left(col.x + col.w + 15, y, s, 'small mark')].join('')
  const project = (y: number, name: string, open: boolean) => [
    r({ x: col.x + 4, y, w: col.w - 8, h: 15 }, open ? 'tile focus' : 'soft', 2), r({ x: col.x + 7, y: y + 3, w: 5, h: 5 }, 'soft', 1), left(col.x + 15, y + 5.5, name),
    `<line class="line" x1="${col.x + 15}" y1="${y + 11}" x2="${col.x + 60}" y2="${y + 11}" />`,
  ].join('')
  return svg(sw, sh, 'The sidebar, top to bottom: its head; Pinned; the projects, each its conversation with its lanes and threads under it; the inactive ones; the foot with notices, Superego and Settings', [
    r(col),
    left(col.x + 5, col.y + 7, 'Projects'), t(col.x + col.w - 22, col.y + 7, '⌕ ··· +', 'small'), note(col.y + 7, 'head'),
    left(col.x + 5, col.y + 19, 'Pinned'), lines(col.x + 8, col.y + 26, [50, 40], 6), note(col.y + 24, 'pinned threads'),
    project(col.y + 40, 'Ledger', true), note(col.y + 47, 'a project'),
    lines(col.x + 15, col.y + 62, [46, 40], 6), left(col.x + 15, col.y + 75, 'Threads'), lines(col.x + 15, col.y + 81, [44], 6), note(col.y + 68, 'its lanes, its threads'),
    project(col.y + 89, 'Public site', false),
    left(col.x + 5, col.y + 110, 'Inactive'), lines(col.x + 8, col.y + 117, [36, 30], 6), note(col.y + 117, 'inactive projects'),
    `<line class="empty" x1="${col.x}" y1="${col.y + 130}" x2="${col.x + col.w}" y2="${col.y + 130}" />`,
    lines(col.x + 8, col.y + 137, [50], 6),
    r({ x: col.x + 4, y: col.y + 144, w: col.w - 8, h: 11 }, 'soft', 2), `<circle class="soft" cx="${col.x + 10}" cy="${col.y + 149.5}" r="2.5" />`, left(col.x + 16, col.y + 149.5, 'Superego'), t(col.x + col.w - 10, col.y + 149.5, '›', 'small'),
    left(col.x + 8, col.y + 163, '⚙ Settings'),
    note(col.y + 137, 'notices'), note(col.y + 149.5, 'Superego (⌘0)'), note(col.y + 163, 'Settings (⌘,)'),
  ].join(''))
}

// ── The sidebar open, collapsed, hidden: small windows (160 × 100) ─────────────────────────────────────────────────
const w = 160, h = 100
function mode(which: 'open' | 'collapsed' | 'hidden') {
  const sBar: Box = { x: 5, y: 5, w: 150, h: 7 }
  const parts = [r(sBar, 'soft')]
  let x = 5
  if (which === 'open') {
    const s: Box = { x: 5, y: 15, w: 40, h: 80 }
    parts.push(r(s, 'tile focus'), lines(10, 22, [26, 20, 28, 18, 24, 22], 8))
    x = 48
  } else if (which === 'collapsed') {
    const s: Box = { x: 5, y: 15, w: 14, h: 80 }
    parts.push(r(s, 'tile focus'))
    for (const [y, n] of [[19, 3], [41, 2], [58, 1]] as const) parts.push(r({ x: 7.5, y, w: 9, h: 5 + n * 5 }, 'soft', 1.5), ...Array.from({ length: n }, (_, i) => `<circle class="soft" cx="12" cy="${y + 7 + i * 5}" r="1.2" />`))
    parts.push(`<circle class="soft" cx="12" cy="89" r="2" />`)
    x = 22
  }
  const thread: Box = { x, y: 15, w: 155 - x, h: 80 }
  parts.push(r(thread, 'soft'), t(thread.x + thread.w / 2, thread.y + 8, 'thread', 'small'), lines(thread.x + 8, thread.y + 22, [thread.w * 0.6, thread.w * 0.7, thread.w * 0.45]), t(thread.x + thread.w / 2, 80, which, 'mark big'))
  const label = which === 'open' ? 'The sidebar open' : which === 'collapsed' ? 'The sidebar collapsed to a column: a group per project, a dot per thread' : 'The sidebar hidden'
  return svg(w, h, label, parts.join(''))
}

// ── On a phone ───────────────────────────────────────────────────────────────────────────────────────────────────────
const pw = 70, ph = 120
const phone = (label: string, body: string) => svg(pw, ph, label, body)
function phoneDrawer() {
  return phone('On a phone, the sidebar is a drawer over the thread, the thread peeking out beside it', [
    r({ x: 5, y: 5, w: 60, h: 9 }, 'soft'), lines(10, 30, [40, 34, 44, 30], 8),
    r({ x: 5, y: 5, w: 52, h: 110 }, 'tile focus'), t(31, 60, 'sidebar', 'mark'), lines(10, 14, [30, 24, 34, 20], 8),
    lines(10, 98, [26], 6), lines(10, 106, [20], 6),
  ].join(''))
}
function phoneSheet() {
  return phone("On a phone, a thread's title opens its sheet: the header, panes and beside", [
    r({ x: 5, y: 5, w: 60, h: 9 }, 'soft'), lines(10, 24, [40, 34, 44], 8),
    r({ x: 5, y: 58, w: 60, h: 57 }, 'tile focus', 4), t(35, 86, 'sheet', 'mark'), lines(12, 70, [30, 24], 6),
  ].join(''))
}

write('anatomy', anatomy())
write('sidebar', sidebar())
for (const which of ['open', 'collapsed', 'hidden'] as const) write(`sidebar-${which}`, mode(which))
for (const which of ['titlebar', 'header', 'beside', 'pane'] as const) write(`place-${which}`, place(which))
write('thread-and-panes', threadAndPanes())
write('phone-drawer', phoneDrawer())
write('phone-sheet', phoneSheet())
