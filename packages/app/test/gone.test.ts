// What went from the UI extension API in 5.73, kept as stubs: a profile's UI importing one still links, and what it
// calls or draws refuses with a word on what to do instead.
import { expect, it } from 'vitest'
import * as stable from '../src/renderer/sdk-ui.ts'
import * as unstable from '../src/renderer/sdk-unstable.ts'
import { GONE_EXPORTS, goneExports } from '../src/renderer/gone.ts'

it('stubs every export that went, none that is still there', () => {
  expect(Object.keys(goneExports('superego/ui'))).toEqual(['RailButton', 'useRailShortcut', 'useSpaceTitle'])
  expect(() => goneExports('superego/ui').RailButton!()).toThrow('RailButton is gone in 5.73: make it a pane')
  expect(() => goneExports('superego/unstable').useSpace!()).toThrow('useSpace is gone in 5.73: make it a pane')
  for (const name of GONE_EXPORTS['superego/ui']) expect(stable).not.toHaveProperty(name)
  for (const name of GONE_EXPORTS['superego/unstable']) expect(unstable).not.toHaveProperty(name)
})
