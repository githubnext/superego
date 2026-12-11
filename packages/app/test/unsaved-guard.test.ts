// Files edited in a window and not yet saved, as the main process asks about them before the window closes or the app
// quits (main/unsaved.ts): Save has each window save its own, Don't save lets them go, Cancel keeps everything; and a
// window's record of them (app-windows.ts), from what its page says.
import { describe, expect, it, vi } from 'vitest'
import { createRouter } from '@superegotools/protocol'
import { MemorySettingsStore, SettingsRegistry } from '@superegotools/settings'

vi.mock('electron', () => ({}))
const { createUnsavedGuard } = await import('../src/main/unsaved.ts')
const { AppWindow } = await import('../src/main/app-windows.ts')
const { appMethods } = await import('../src/main/app-endpoint.ts')
type UnsavedChoice = import('../src/main/unsaved.ts').UnsavedChoice

const holder = (unsaved: string[], saves = true) => ({ unsaved, leaving: false, saveUnsaved: vi.fn(async () => saves) })

describe('the question before windows go', () => {
  it('goes without asking when nothing is unsaved', async () => {
    const ask = vi.fn(async (): Promise<UnsavedChoice> => 'cancel')
    const guard = createUnsavedGuard(ask)
    expect(guard.holds([holder([])])).toBe(false)
    expect(await guard.leave([holder([])])).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('asks once about every window’s files; Cancel stays, and saves nothing', async () => {
    const ask = vi.fn(async (): Promise<UnsavedChoice> => 'cancel')
    const guard = createUnsavedGuard(ask)
    const a = holder(['a.md'])
    const b = holder(['b.md', 'c.md'])
    expect(await guard.leave([a, b, holder([])])).toBe(false)
    expect(ask).toHaveBeenCalledWith(['a.md', 'b.md', 'c.md'], [a, b])
    expect(a.saveUnsaved).not.toHaveBeenCalled()
    expect(guard.holds([a, b])).toBe(true)
  })

  it('saves each window’s on Save, and goes only if all were saved', async () => {
    const guard = createUnsavedGuard(async () => 'save')
    const a = holder(['a.md'])
    const failing = holder(['b.md'], false)
    expect(await guard.leave([a, failing])).toBe(false)
    expect(a.saveUnsaved).toHaveBeenCalled()
    expect(failing.leaving).toBe(false)
    const b = holder(['b.md'])
    expect(await guard.leave([b])).toBe(true)
    expect(b.leaving).toBe(true)
  })

  it('lets them go unsaved on Don’t save, and doesn’t ask again', async () => {
    const ask = vi.fn(async (): Promise<UnsavedChoice> => 'discard')
    const guard = createUnsavedGuard(ask)
    const a = holder(['a.md'])
    expect(await guard.leave([a])).toBe(true)
    expect(a.saveUnsaved).not.toHaveBeenCalled()
    expect(guard.holds([a])).toBe(false)
    expect(await guard.leave([a])).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('answers a second ask with the question already open', async () => {
    let choose: (choice: UnsavedChoice) => void = () => {}
    const ask = vi.fn(() => new Promise<UnsavedChoice>((resolve) => { choose = resolve }))
    const guard = createUnsavedGuard(ask)
    const a = holder(['a.md'])
    const first = guard.leave([a])
    const second = guard.leave([a])
    choose('discard')
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

describe('a window’s unsaved files', () => {
  function setUp() {
    const settings = new SettingsRegistry(new MemorySettingsStore())
    const sent: string[] = []
    const browser = { isFullScreen: () => false, webContents: { isDestroyed: () => false, send: (_channel: string, event: { method: string }) => sent.push(event.method) } }
    const window = new AppWindow('w1', browser as never, (w) => appMethods(w, {
      settings, router: createRouter(), notifier: { refreshBadge: vi.fn() },
      service: { state: { phase: 'current', busy: false, deferred: false } },
      owner: { state: { foreign: [], left: false, phase: 'idle' } },
      updates: { state: { phase: 'off', version: '0.0.0' } },
      machines: {} as never, windows: {} as never, desktop: {} as never, build: undefined,
    }))
    return { window, sent }
  }

  it('keeps what its page says, asks it to save, and hears whether it did', async () => {
    const { window, sent } = setUp()
    await window.methods['app.unsaved']({ files: ['notes.md'] })
    expect(window.unsaved).toEqual(['notes.md'])
    const saved = window.saveUnsaved()
    expect(sent).toContain('app.saveUnsaved')
    await window.methods['app.unsaved']({ files: [] })
    expect(await saved).toBe(true)

    await window.methods['app.unsaved']({ files: ['notes.md'] })
    const failed = window.saveUnsaved()
    await window.methods['app.unsaved']({ files: ['notes.md'] })
    expect(await failed).toBe(false)
  })

  it('forgets them as its page loads again (they went with it)', async () => {
    const { window } = setUp()
    await window.methods['app.unsaved']({ files: ['notes.md'] })
    window.pageLoaded()
    expect(window.unsaved).toEqual([])
  })
})
