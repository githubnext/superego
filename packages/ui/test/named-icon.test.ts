// Phosphor's icons by name (named-icon.tsx): the whole set, each loaded when it's first drawn.
import { expect, it } from 'vitest'
import { hasIconNamed, iconNames, kebabName, loadIcon } from '../src/named-icon.tsx'

it("names icons as Phosphor's site does", () => {
  expect(kebabName('RocketLaunch')).toBe('rocket-launch')
  expect(kebabName('ArrowUDownLeft')).toBe('arrow-u-down-left')
  expect(kebabName('Acorn')).toBe('acorn')
})

it('knows the whole set, not a hand-picked few, and loads one when asked', async () => {
  expect(iconNames().length).toBeGreaterThan(1000)
  expect(hasIconNamed('rocket-launch')).toBe(true)
  expect(hasIconNamed('not-an-icon')).toBe(false)
  const icon = await loadIcon('rocket-launch')
  expect(icon?.displayName).toBe('RocketLaunchIcon')
  expect(await loadIcon('rocket-launch')).toBe(icon)
  expect(await loadIcon('not-an-icon')).toBeUndefined()
})
