// Random canvases (fuzz.ts: the agent's rounds, prompts from references run once or more or kept in their row,
// pictures added, things dragged by hand), seeded: the layout's promises hold on every one. Nothing it places lands on
// anything, no line runs through a frame, its label, a prompt, a note or a head, nothing there moves when something is
// added or when something is moved by hand, every link (references → prompt → images too) is drawn, and the same canvas is laid out and drawn the same.
import { expect, it } from 'vitest'
import * as model from '../src/model.ts'
import { play, points, score, story, summary } from './fuzz.ts'

const SEEDS = 240

it(`lays out ${SEEDS} random canvases without overlaps, lines through things, or moving what was there`, () => {
  const scores = []
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { a, score: s, bad, edges } = score(model, play(model, story(seed)))
    expect(bad.overlaps, `seed ${seed}: overlapping`).toEqual([])
    expect(bad.through, `seed ${seed}: lines through`).toEqual([])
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
  expect(summary(scores)).toMatchObject({ overlaps: 0, through: 0, 'moved on add': 0, 'moved on move': 0 })
})
