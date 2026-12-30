// @vitest-environment happy-dom
// Composer iOS dictation flow: visibility, adaptive A/B spectrum, hold-to-send, slide-to-cancel,
// tap-to-lock + tap-to-send, explicit cancel, model download prepare, lingo snap, and error handling.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IosDictationBridge, IosDictationEvent, IosDictationStatus, SuperegoBridge } from '../src/shared/bridge.ts'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

type FakeDictation = {
  ios: NonNullable<SuperegoBridge['ios']>
  status: ReturnType<typeof vi.fn<IosDictationBridge['status']>>
  prepare: ReturnType<typeof vi.fn<IosDictationBridge['prepare']>>
  start: ReturnType<typeof vi.fn<IosDictationBridge['start']>>
  stop: ReturnType<typeof vi.fn<IosDictationBridge['stop']>>
  cancel: ReturnType<typeof vi.fn<IosDictationBridge['cancel']>>
  emit(event: IosDictationEvent): void
}

function makeFakeDictation(options: { capabilities?: string[]; status?: IosDictationStatus; text?: string } = {}): FakeDictation {
  const listeners = new Set<(event: IosDictationEvent) => void>()
  const status = vi.fn<IosDictationBridge['status']>().mockResolvedValue(options.status ?? { ready: true, downloading: false })
  const prepare = vi.fn<IosDictationBridge['prepare']>().mockResolvedValue({ ready: true })
  const start = vi.fn<IosDictationBridge['start']>().mockResolvedValue({ started: true })
  const stop = vi.fn<IosDictationBridge['stop']>().mockResolvedValue({ text: options.text ?? 'ship super ego to work box', duration: 1.5 })
  const cancel = vi.fn<IosDictationBridge['cancel']>().mockResolvedValue({ cancelled: true })
  const ios: NonNullable<SuperegoBridge['ios']> = {
    capabilities: vi.fn().mockResolvedValue(options.capabilities ?? ['dictation']),
    dictation: {
      status,
      prepare,
      start,
      stop,
      cancel,
      onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    },
  }
  return { ios, status, prepare, start, stop, cancel, emit: (event) => { for (const fn of listeners) fn(event) } }
}

function pointer(el: Element, type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', clientX = 200) {
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'touch', clientX }))
}

function setTextarea(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

const mic = () => document.querySelector<HTMLButtonElement>('.composer__mic')
const textarea = () => document.querySelector<HTMLTextAreaElement>('.dock textarea')!
const errorText = () => document.querySelector('.composer__error')?.textContent ?? ''

let daemon: TestDaemon
let ui: TestWindow | undefined
let currentBridge: SuperegoBridge | undefined
let pendingIos: SuperegoBridge['ios']

beforeEach(async () => {
  daemon = await testDaemon({ model: 'echo' })
  currentBridge = window.superego
  pendingIos = undefined
  Object.defineProperty(window, 'superego', {
    configurable: true,
    get: () => currentBridge,
    set: (bridge: SuperegoBridge | undefined) => {
      if (bridge && pendingIos) bridge.ios = pendingIos
      currentBridge = bridge
    },
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await ui?.unmount()
  ui = undefined
  pendingIos = undefined
  Object.defineProperty(window, 'superego', { configurable: true, writable: true, value: currentBridge })
  await daemon.close()
})

async function mountWithIos(ios: SuperegoBridge['ios'], title = 'Superego DictationLab') {
  const thread = await daemon.thread(undefined, { title })
  await daemon.call('thread.send', { thread: thread.id, text: 'Remember `workbox` and `DictationLab`.' })
  pendingIos = ios
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => document.querySelector('.dock textarea') !== null, 'composer mounted')
  await ui.until(
    () => [...document.querySelectorAll('.msg--user')].some((m) => m.textContent?.includes('workbox')),
    'seed message loaded into transcript',
  )
  return thread
}

describe('iOS composer dictation', () => {
  it('hides the mic button on desktop / non-dictation builds and shows it beside Send when advertised', async () => {
    await mountWithIos(undefined)
    expect(mic()).toBeNull()
    await ui!.unmount()
    ui = undefined

    const noDict = makeFakeDictation({ capabilities: ['externalLinks'] })
    await mountWithIos(noDict.ios)
    await new Promise((r) => setTimeout(r, 20))
    expect(mic()).toBeNull()
    await ui!.unmount()
    ui = undefined

    const withDict = makeFakeDictation({ capabilities: ['dictation'] })
    await mountWithIos(withDict.ios)
    await ui!.until(() => mic() !== null, 'mic button appears')
    expect(mic()!.closest('.composer__action')).not.toBeNull()
  })

  it('uses Variant A (inside pill) when empty, updates spectrum on level events, and auto-sends with lingo snap on hold → release', async () => {
    const fake = makeFakeDictation({ text: 'push dictation lab to work box for super ego!' })
    let resolveStop!: (value: { text: string; duration: number }) => void
    fake.stop.mockImplementation(() => new Promise((r) => { resolveStop = r }))
    await mountWithIos(fake.ios)
    await ui!.until(() => mic() !== null, 'mic ready')

    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => document.querySelector('.dictation-inline') !== null, 'Variant A inline overlay shown')
    expect(document.querySelector('.dictation-ribbon')).toBeNull()
    expect(document.querySelector('.composer.has-overlay')).not.toBeNull()
    await ui!.until(() => fake.start.mock.calls.length === 1, 'native start called')

    fake.emit({ type: 'level', level: 0.85, duration: 3.2 })
    await ui!.until(() => document.querySelector('.dictation__timer')?.textContent === '0:03', 'timer updated from level event')
    const bars = [...document.querySelectorAll<HTMLElement>('.dictation__bar')]
    expect(bars.length).toBe(20)
    expect(bars.some((b) => parseInt(b.style.height, 10) > 6)).toBe(true)

    // Hold >= 220 ms and release → transcribing shimmer, then lingo snap + auto-send.
    now = 1400
    pointer(mic()!, 'pointerup', 200)
    await ui!.until(() => document.querySelector('.dictation__shimmer')?.textContent === 'Transcribing…', 'shimmer shown')
    expect(fake.stop).toHaveBeenCalledTimes(1)

    resolveStop({ text: 'push dictation lab to work box for super ego!', duration: 3.2 })
    await ui!.until(
      () => [...document.querySelectorAll('.msg--user')].some((m) => m.textContent?.includes('push DictationLab to workbox for Superego!')),
      'lingo-snapped message auto-sent to transcript',
    )
    expect(document.querySelector('.dictation-inline')).toBeNull()
  })

  it('uses Variant B (joined ribbon above pill) when draft text exists and appends dictated text on auto-send', async () => {
    const fake = makeFakeDictation({ text: 'also check work box' })
    await mountWithIos(fake.ios)
    await ui!.until(() => mic() !== null, 'mic ready')

    setTextarea(textarea(), 'Existing draft:')
    await ui!.until(() => textarea().value === 'Existing draft:', 'draft entered')

    let now = 2000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => document.querySelector('.dock__join.dictation-ribbon') !== null, 'Variant B ribbon shown')
    expect(document.querySelector('.dictation-inline')).toBeNull()
    expect(textarea().value).toBe('Existing draft:')
    await ui!.until(() => fake.start.mock.calls.length === 1, 'native start called')

    now = 2500
    pointer(mic()!, 'pointerup', 200)
    await ui!.until(
      () => [...document.querySelectorAll('.msg--user')].some((m) => m.textContent?.includes('Existing draft: also check workbox')),
      'combined draft + dictated text auto-sent',
    )
  })

  it('cancels on slide left >55 px during hold without sending', async () => {
    const fake = makeFakeDictation({ text: 'should not send' })
    await mountWithIos(fake.ios)
    await ui!.until(() => mic() !== null, 'mic ready')

    let now = 3000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => fake.start.mock.calls.length === 1, 'native start called')
    expect(document.querySelector('.dictation__hint')?.textContent).toBe('← Slide to cancel')

    pointer(mic()!, 'pointermove', 130) // dx = -70 (< -55)
    await ui!.until(() => document.querySelector('.dictation__hint')?.textContent === 'Release to cancel', 'cancel hint shown')
    expect(document.querySelector('.dictation__bars.is-muted')).not.toBeNull()

    now = 3500
    pointer(mic()!, 'pointerup', 130)
    await ui!.until(() => fake.cancel.mock.calls.length === 1, 'native cancel called')
    expect(fake.stop).not.toHaveBeenCalled()
    expect(document.querySelector('.dictation-inline')).toBeNull()
  })

  it('locks into hands-free mode on quick tap (<220 ms), supports explicit Cancel (×) and second tap to send', async () => {
    const fake = makeFakeDictation({ text: 'hands free dictation lab' })
    await mountWithIos(fake.ios)
    await ui!.until(() => mic() !== null, 'mic ready')

    let now = 4000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    // Quick tap → locked
    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => fake.start.mock.calls.length === 1, 'native start called')
    now = 4100 // 100 ms < 220 ms
    pointer(mic()!, 'pointerup', 200)
    await ui!.until(() => document.querySelector('.dictation__cancel') !== null, 'Cancel button shown in locked mode')
    expect(mic()!.getAttribute('aria-label')).toBe('Stop recording')

    // Click explicit Cancel (×)
    document.querySelector<HTMLButtonElement>('.dictation__cancel')!.click()
    await ui!.until(() => fake.cancel.mock.calls.length === 1, 'explicit cancel called')
    expect(fake.stop).not.toHaveBeenCalled()
    expect(document.querySelector('.dictation-inline')).toBeNull()

    // Tap again → lock → second tap → stop & auto-send
    now = 5000
    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => fake.start.mock.calls.length === 2, 'second native start called')
    now = 5080
    pointer(mic()!, 'pointerup', 200)
    await ui!.until(() => mic()!.getAttribute('aria-label') === 'Stop recording', 'locked again')

    now = 5900
    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(
      () => [...document.querySelectorAll('.msg--user')].some((m) => m.textContent?.includes('hands free DictationLab')),
      'second tap stopped and auto-sent',
    )
  })

  it('triggers prepare() with live download progress when model is not ready, then lets user record', async () => {
    const fake = makeFakeDictation({ status: { ready: false, downloading: false } })
    let resolvePrepare!: (value: { ready: boolean }) => void
    fake.prepare.mockImplementation(() => new Promise((r) => { resolvePrepare = r }))
    await mountWithIos(fake.ios)
    await ui!.until(() => mic() !== null, 'mic ready')

    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => document.querySelector('.dictation__preparing') !== null, 'preparing UI shown')
    expect(fake.prepare).toHaveBeenCalledTimes(1)
    expect(fake.start).not.toHaveBeenCalled()

    fake.emit({ type: 'download', progress: 0.65 })
    await ui!.until(() => Boolean(document.querySelector('.dictation__label')?.textContent?.includes('65%')), 'download progress shown')

    // User releases while downloading, then download completes → returns cleanly to idle ready to record.
    pointer(mic()!, 'pointerup', 200)
    resolvePrepare({ ready: true })
    await ui!.until(() => document.querySelector('.dictation__preparing') === null, 'returned to idle after prepare')
    expect(fake.start).not.toHaveBeenCalled()
  })

  it('surfaces empty speech, stop errors, and native error events in .composer__error without sending', async () => {
    const fake = makeFakeDictation({ text: '   ' })
    await mountWithIos(fake.ios)
    await ui!.until(() => mic() !== null, 'mic ready')

    let now = 6000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    // 1. Empty transcript → "No speech detected"
    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => fake.start.mock.calls.length === 1, 'started')
    now = 6400
    pointer(mic()!, 'pointerup', 200)
    await ui!.until(() => errorText().includes('No speech detected'), 'empty speech error surfaced')

    // 2. Native error event
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.emit({ type: 'error', message: 'Microphone permission denied' })
    await ui!.until(() => errorText().includes('Microphone permission denied'), 'native error event surfaced')

    // 3. stop() rejection
    fake.stop.mockRejectedValueOnce(new Error('Audio engine failed'))
    now = 7000
    pointer(mic()!, 'pointerdown', 200)
    await ui!.until(() => fake.start.mock.calls.length === 2, 'started again')
    now = 7400
    pointer(mic()!, 'pointerup', 200)
    await ui!.until(() => errorText().includes('Audio engine failed'), 'stop rejection surfaced')
    expect(consoleErr).toHaveBeenCalled()
  })
})
