// @vitest-environment happy-dom
// The agent's pointer and outline in the page it drives (overlay.ts): built with DOM APIs and CSSOM alone, so a page's
// strict CSP (no inline styles) or Trusted Types can't block it.
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_MARKS } from '@superegotools/protocol'
import { OVERLAY_SCRIPT, overlayCall } from '../src/overlay.ts'

afterEach(() => {
  document.body.innerHTML = ''
  delete (globalThis as { __superegoAgent?: unknown }).__superegoAgent
  vi.restoreAllMocks()
})

it('draws its pointer and outline with no style attribute, <style> element or innerHTML', async () => {
  expect(OVERLAY_SCRIPT).not.toMatch(/setAttribute\(\s*['"]style['"]|innerHTML|<style/)
  const attach = vi.spyOn(Element.prototype, 'attachShadow')
  const run = (code: string) => (0, eval)(code) as unknown
  expect(run(OVERLAY_SCRIPT)).toBe(true)
  run(overlayCall('outline', { x: 10, y: 20, width: 30, height: 40 }))
  await run(overlayCall('point', 50, 60))
  const host = document.querySelector<HTMLElement>(AGENT_MARKS)!
  expect(host.style.position).toBe('fixed')
  const root = attach.mock.results[0]!.value as ShadowRoot
  expect(root.querySelector('style')).toBeNull()
  const [outline, pointer] = [...root.children] as HTMLElement[]
  expect(outline!.style.opacity).toBe('1')
  expect(outline!.style.left).toBe('7px')
  expect(pointer!.localName).toBe('svg')
  expect(pointer!.style.opacity).toBe('1')
  expect(pointer!.style.transform).toMatch(/translate\(47px, ?58px\)/)
})
