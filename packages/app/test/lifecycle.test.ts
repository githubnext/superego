// The app's windows coming and going: only the user's count, not the attic (the never-shown window the agent's
// out-of-sight pages are drawn in), so the last of theirs closing is heard with the attic alive; the Dock's click with
// only the attic left opens one again; and windows closing as the app quits (an update's too) aren't the user's doing.
import { expect, it, vi } from 'vitest'
import { createLifecycle } from '../src/main/lifecycle.ts'

/** The user's windows, and the app's own never-shown one beside them. */
function app() {
  const user = new Set(['w1'])
  const attic = new Set<string>()
  const allClosed = vi.fn()
  const reopen = vi.fn(() => { user.add('w2') })
  const lifecycle = createLifecycle({ windowsOpen: () => user.size, allClosed, reopen })
  /** Every window Electron has, the attic's too: what it'd go by. */
  const electrons = () => user.size + attic.size
  return { user, attic, allClosed, reopen, lifecycle, electrons }
}

it("hears the user's last window close while the agent's attic is open", () => {
  const { user, attic, allClosed, lifecycle, electrons } = app()
  attic.add('attic')
  user.delete('w1')
  lifecycle.closed()
  // Electron still has a window (the attic): its own window-all-closed wouldn't come, so Linux without the menu bar wouldn't quit.
  expect(electrons()).toBe(1)
  expect(allClosed).toHaveBeenCalledOnce()
})

it('opens a window again on the Dock\'s click with only the attic alive, not with one of the user\'s', () => {
  const { user, attic, reopen, lifecycle } = app()
  lifecycle.activate()
  expect(reopen).not.toHaveBeenCalled()
  attic.add('attic')
  user.delete('w1')
  lifecycle.activate()
  expect(reopen).toHaveBeenCalledOnce()
  expect(user.size).toBe(1)
})

it('takes windows closing as the app quits (an update too) for the quit, not the user closing the last', () => {
  const { user, allClosed, lifecycle } = app()
  lifecycle.quitting()
  user.delete('w1')
  lifecycle.closed()
  expect(allClosed).not.toHaveBeenCalled()
})
