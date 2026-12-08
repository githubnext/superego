// Keyboard capture for Terminal panes: Shift+Escape leaves the terminal, Escape alone is the shell's, Return re-enters.
import { describe, expect, it } from 'vitest'
import { isReenterKey, isReleaseKey, type KeyLike } from '../src/keys.ts'

const key = (k: string, extra: Partial<KeyLike> = {}): KeyLike => ({
  key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, ...extra,
})

describe('isReleaseKey', () => {
  it('is Shift+Escape alone, held down too', () => {
    expect(isReleaseKey(key('Escape', { shiftKey: true }))).toBe(true)
    expect(isReleaseKey(key('Escape', { shiftKey: true, repeat: true }))).toBe(true)
  })

  it("leaves Escape alone and with other modifiers to the shell, and composing to the input method", () => {
    expect(isReleaseKey(key('Escape'))).toBe(false)
    expect(isReleaseKey(key('Escape', { shiftKey: true, metaKey: true }))).toBe(false)
    expect(isReleaseKey(key('Escape', { shiftKey: true, ctrlKey: true }))).toBe(false)
    expect(isReleaseKey(key('Escape', { shiftKey: true, altKey: true }))).toBe(false)
    expect(isReleaseKey(key('Escape', { shiftKey: true, isComposing: true }))).toBe(false)
    expect(isReleaseKey(key('Enter', { shiftKey: true }))).toBe(false)
  })
})

describe('isReenterKey', () => {
  it('matches bare Return and rejects modifiers, repeat, composing, and other keys', () => {
    expect(isReenterKey(key('Enter'))).toBe(true)
    expect(isReenterKey(key('Enter', { shiftKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { metaKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { ctrlKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { altKey: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { repeat: true }))).toBe(false)
    expect(isReenterKey(key('Enter', { isComposing: true }))).toBe(false)
    expect(isReenterKey(key('Escape'))).toBe(false)
  })
})
