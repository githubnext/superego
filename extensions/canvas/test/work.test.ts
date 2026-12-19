// What this daemon is making: a prompt kept as running, or an image as being made, that no run here claims is said to
// be interrupted; what a run claims, a page being captured and an added picture are left as they are.
import { expect, it } from 'vitest'
import { addPromptNode, addRun } from '../src/model.ts'
import { EMPTY, type Canvas, type Frame } from '../src/shared.ts'
import { createWork, interrupted, interruptedIds, INTERRUPTED } from '../src/work.ts'

const page: Frame = { id: 'r1a', letter: 'A', label: 'p', url: 'http://localhost/', viewport: { width: 1280, height: 800 }, scheme: 'light', state: { kind: 'capturing' } }
const added: Frame = { ...page, id: 'r1b', letter: 'B', kind: 'image', added: true }
const base: Canvas = { ...EMPTY, rounds: [{ id: 'r1', n: 1, kind: 'Pages', at: 0, cards: [], frames: [page, added] }] }
const node = addPromptNode(base, { text: 'Sketch', inputs: [], n: 2, size: { width: 1024, height: 1024 }, quality: 'low', centre: { x: 0, y: 0 } })
const { canvas } = addRun(node.canvas, node.round.prompt!.id, 'openai/gpt-image-2')

it("says what no run here claims was interrupted, and leaves what one does, a page being captured and an added picture", () => {
  const work = createWork()
  const after = interrupted(canvas, work.ours('t'))
  expect(after.rounds[1]!.prompt!.state).toEqual({ kind: 'failed', error: INTERRUPTED })
  expect(after.rounds[1]!.frames.map((f) => [f.state, f.error])).toEqual([[{ kind: 'failed', error: INTERRUPTED }, INTERRUPTED], [{ kind: 'failed', error: INTERRUPTED }, INTERRUPTED]])
  expect(after.rounds[0]).toBe(canvas.rounds[0])
  expect(interruptedIds(after)).toEqual(['r2-p', 'r2a', 'r2b'])

  expect(work.claimPrompt('t', 'r2-p')).toBe(true)
  expect(work.claimPrompt('t', 'r2-p')).toBe(false)
  work.claimImages('t', ['r2a', 'r2b'])
  expect(interrupted(canvas, work.ours('t'))).toBe(canvas)
  // Another thread's are its own.
  expect(interrupted(canvas, work.ours('u'))).not.toBe(canvas)

  work.releaseImages('t', ['r2b'])
  const one = interrupted(canvas, work.ours('t'))
  expect(one.rounds[1]!.prompt).toBe(canvas.rounds[1]!.prompt)
  expect(interruptedIds(one)).toEqual(['r2b'])
  work.releasePrompt('t', 'r2-p')
  expect(work.claimPrompt('t', 'r2-p')).toBe(true)
})
