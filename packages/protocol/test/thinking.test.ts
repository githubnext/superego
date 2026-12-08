// A level a model lacks runs at the nearest it has: the next up, else down, as pi-ai moves one.
import { expect, it } from 'vitest'
import { nearestThinking } from '../src/thinking.ts'

it('keeps a level the model has, else takes the nearest above, else below', () => {
  const claude = ['low', 'medium', 'high', 'max']
  expect(nearestThinking('medium', claude)).toBe('medium')
  expect(nearestThinking('xhigh', claude)).toBe('max')
  expect(nearestThinking('off', claude)).toBe('low')
  expect(nearestThinking('max', ['low', 'medium', 'high'])).toBe('high')
  expect(nearestThinking('medium', [])).toBeUndefined()
})
