// Random canvases (fuzz.ts: the agent's rounds, prompts from references run once or more or kept in their row,
// pictures added, things dragged by hand), seeded: the layout's promises hold on every one. Nothing it places lands on
// anything, no line runs through a frame, its label, a prompt, a note or a head, nor along another group's line (one on
// the other, which goes where can't be told), nothing there moves when something is added or when something is moved
// by hand, every link (references → prompt → images too) is drawn, and the same canvas is laid out and drawn the same.
import { expect, it } from 'vitest'
import * as edgesMod from '../src/edges.ts'
import * as modelMod from '../src/model.ts'
import { cornerFaults, play, points, score, stability, story, summary } from './fuzz.ts'

const model = { ...modelMod, ...edgesMod }

const SEEDS = 240

it(`lays out ${SEEDS} random canvases without overlaps, lines through things or along each other, or moving what was there`, () => {
  const scores = []
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { a, score: s, bad, edges } = score(model, play(model, story(seed)))
    expect(bad.overlaps, `seed ${seed}: overlapping`).toEqual([])
    expect(bad.through, `seed ${seed}: lines through`).toEqual([])
    expect(s.alongside, `seed ${seed}: lines along each other`).toBe(0)
    expect(s.movedOnAdd, `seed ${seed}: moved when something was added`).toBe(0)
    // A move by hand moves what was moved, nothing else: not the rest of its row, the rows below or a head.
    expect(s.movedOnMove, `seed ${seed}: moved with what was moved by hand`).toBe(0)
    // A line from each frame to each made from it: none missing for want of a way.
    expect(edges.reduce((n, e) => n + points(e.d).length, 0), `seed ${seed}: lines`).toBe(s.links)
    // Played again, the same.
    const again = score(model, play(model, story(seed)))
    expect(again.a.items.map((i) => i.rect), `seed ${seed}: laid out again`).toEqual(a.items.map((i) => i.rect))
    expect(again.edges, `seed ${seed}: drawn again`).toEqual(edges)
    scores.push(s)
  }
  expect(summary(scores)).toMatchObject({ overlaps: 0, through: 0, alongside: 0, 'moved on add': 0, 'moved on move': 0 })
})

// Each group's corners rounded alike (where its lines run together, one curve), as wide on both legs (no kink), never
// so round that two eat the leg between them, a line never crossing itself (and, above, never through a thing).
it(`rounds the corners of ${SEEDS} random canvases' lines alike, without a kink`, () => {
  let corners = 0
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { edges } = score(model, play(model, story(seed)))
    for (const e of edges) {
      expect(cornerFaults(e.d), `seed ${seed}: ${e.ids.join(',')}`).toEqual([])
      corners += (e.d.match(/C/g) ?? []).length
    }
  }
  expect(corners).toBeGreaterThan(5000)
})

// Dragging a frame a little at a time, as the board redraws its lines at each step: no other line moves unless the
// frame is in its way (not even set apart from the dragged frame's lines where they come to run along it: that waits
// for the drop), and the frame's own lines keep their shape, changing it seldom and hardly ever back again (3.2% of
// steps and 7 back again, each routed afresh at every step, as they were).
it('keeps the lines still while a frame is dragged', () => {
  const all = { othersSteps: 0, twitched: 0, ownSteps: 0, flips: 0, flipsBack: 0 }
  for (let seed = 1; seed <= 60; seed++) {
    const s = stability(model, play(model, story(seed)))
    if (!s) continue
    expect(s.twitched, `seed ${seed}: lines not in the way moved`).toBe(0)
    for (const k of Object.keys(all) as (keyof typeof all)[]) all[k] += s[k]
  }
  expect(all.othersSteps).toBeGreaterThan(5000)
  expect(all.flips / all.ownSteps).toBeLessThan(0.025)
  expect(all.flipsBack).toBeLessThanOrEqual(3)
})
