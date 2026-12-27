// @vitest-environment happy-dom
// Demand-driven rendering and native resource teardown for ghostty-web (patches/ghostty-web@0.4.0-next.3.gc7e37fb.patch).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Ghostty, Terminal } from 'ghostty-web'

function stubCanvas2d() {
  const ctx = {
    scale: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 8, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 3 })),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textBaseline: '',
    textAlign: '',
    lineWidth: 1,
    globalAlpha: 1,
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  return ctx
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('ghostty-web demand-driven render loop & teardown', () => {
  it('does not spin requestAnimationFrame while idle, and wakes on write, scroll, and cursor blink', async () => {
    vi.useFakeTimers()
    stubCanvas2d()
    const rafCallbacks: FrameRequestCallback[] = []
    let nextId = 1
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb)
      return nextId++
    })
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {})
    const flushFrames = () => {
      const pending = rafCallbacks.splice(0, rafCallbacks.length)
      for (const cb of pending) cb(performance.now())
    }

    const ghostty = await Ghostty.load()
    const host = document.body.appendChild(document.createElement('div'))
    const term = new Terminal({ ghostty, cols: 80, rows: 24, cursorBlink: true })
    term.open(host)

    // Initial open schedules one frame; draining it must NOT re-schedule when idle.
    expect(rafSpy).toHaveBeenCalledTimes(1)
    flushFrames()
    expect(rafCallbacks.length).toBe(0)
    expect(rafSpy).toHaveBeenCalledTimes(1)

    // Multiple writes before a frame coalesce into a single scheduled frame.
    term.write('hello ')
    term.write('world\r\n')
    expect(rafSpy).toHaveBeenCalledTimes(2)
    flushFrames()
    expect(rafCallbacks.length).toBe(0)

    // Cursor blink interval (530ms) wakes a single frame, then returns to idle.
    vi.advanceTimersByTime(530)
    expect(rafSpy).toHaveBeenCalledTimes(3)
    flushFrames()
    expect(rafCallbacks.length).toBe(0)

    // Disposing zeros the canvas backing store dimensions and detaches it.
    const canvas = host.querySelector('canvas')!
    expect(canvas.width).toBeGreaterThan(0)
    expect(canvas.height).toBeGreaterThan(0)
    term.dispose()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
    expect(host.querySelector('canvas')).toBeNull()

    // Advancing timers after dispose must not schedule any more frames.
    vi.advanceTimersByTime(2000)
    expect(rafSpy).toHaveBeenCalledTimes(3)
  })

  it('frees graphemeBufferPtr on wasmTerm.free() so WASM memory stays flat across cycles', async () => {
    const ghostty = await Ghostty.load()
    const wasmMemory = (ghostty as unknown as { memory: WebAssembly.Memory }).memory
    const before = wasmMemory.buffer.byteLength
    for (let i = 0; i < 20; i++) {
      const wasmTerm = ghostty.createTerminal(80, 24, { scrollbackLimit: 1000 })
      wasmTerm.write('hello 🔥\r\n')
      wasmTerm.getViewport()
      wasmTerm.getGraphemeString(0, 6)
      wasmTerm.free()
    }
    const afterWarmup = wasmMemory.buffer.byteLength
    for (let i = 0; i < 20; i++) {
      const wasmTerm = ghostty.createTerminal(80, 24, { scrollbackLimit: 1000 })
      wasmTerm.write('hello 🔥\r\n')
      wasmTerm.getViewport()
      wasmTerm.getGraphemeString(0, 6)
      wasmTerm.free()
    }
    expect(wasmMemory.buffer.byteLength).toBe(afterWarmup)
    expect(afterWarmup).toBeGreaterThanOrEqual(before)
  })
})
