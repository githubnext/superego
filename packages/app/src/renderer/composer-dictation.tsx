// Bundled iOS dictation (Parakeet Ultra Q4_K_M) controller and adaptive A/B spectrum UI for the composer.
// - Visibility: shown only when `window.superego.ios?.capabilities()` includes `'dictation'`.
// - Gestures (220 ms threshold):
//   • Hold → release: starts immediately; sliding left >55 px switches to cancel; release transcribes & auto-sends.
//   • Tap (<220 ms) → tap again: locks into hands-free recording with explicit Cancel (×) & Stop; second tap transcribes & auto-sends.
// - Adaptive feedback:
//   • Empty composer (Variant A — inside pill): overlays the textarea inside `.dock__box` with zero vertical jump.
//   • Existing draft (Variant B — above pill): joined `.dock__join` ribbon above `.dock__box` keeping draft visible.
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { StopIcon, XIcon } from '@superegotools/ui'
import type { IosDictationBridge, SuperegoBridge } from '../shared/bridge.ts'
import { snapDictationLingo, type LingoContext } from './dictation-lingo.ts'

export type DictationPhase = 'idle' | 'preparing' | 'holding' | 'locked' | 'transcribing'
export type DictationVariant = 'inside' | 'above'

/** Hold vs quick-tap threshold in milliseconds. */
export const HOLD_THRESHOLD_MS = 220
/** Horizontal slide-left distance (in CSS pixels) to enter cancel state during hold-to-talk. */
export const SLIDE_CANCEL_PX = 55
const BAR_COUNT = 20

/** Cache capability checks per `window.superego.ios` instance so repeated mounts don't re-IPC, while tests stay isolated. */
const capabilityCache = new WeakMap<NonNullable<SuperegoBridge['ios']>, Promise<boolean>>()

function hasDictationCapability(ios: SuperegoBridge['ios']): Promise<boolean> | undefined {
  if (!ios?.dictation || typeof ios.capabilities !== 'function') return undefined
  let cached = capabilityCache.get(ios)
  if (!cached) {
    cached = ios.capabilities()
      .then((caps) => caps.includes('dictation'))
      .catch((error) => {
        console.error('Reading iOS capabilities failed', error)
        return false
      })
    capabilityCache.set(ios, cached)
  }
  return cached
}

/** True only inside an iOS app build whose native bridge advertises the `'dictation'` capability. */
export function useDictationAvailable(): boolean {
  const ios = typeof window !== 'undefined' ? window.superego?.ios : undefined
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    const check = hasDictationCapability(ios)
    if (!check) { setAvailable(false); return }
    let live = true
    void check.then((yes) => { if (live) setAvailable(yes) })
    return () => { live = false }
  }, [ios])
  return available
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function barsForLevel(level: number, phase: number): number[] {
  const clamped = Math.max(0, Math.min(1, level))
  const out: number[] = new Array(BAR_COUNT)
  for (let i = 0; i < BAR_COUNT; i++) {
    // Organic envelope across the bar array: slightly fuller in the middle, animated by phase.
    const center = 1 - Math.abs((i / (BAR_COUNT - 1)) * 2 - 1) * 0.35
    const wave = 0.45 + 0.55 * Math.abs(Math.sin(phase + i * 0.58) * Math.cos(phase * 0.42 - i * 0.23))
    out[i] = Math.max(0.08, Math.min(1, clamped * center * wave))
  }
  return out
}

const REST_BARS: number[] = new Array(BAR_COUNT).fill(0.12)

export type UseComposerDictationOptions = {
  /** Identity of the active thread/draft; changing it cancels any in-flight recording so it can't send to the wrong thread. */
  resetKey: string
  /** Current composer draft text (used to choose Variant A vs B and to append on auto-send). */
  text: string
  /** Disable starting dictation (read-only, archived, disconnected, or pending file reads). */
  disabled?: boolean
  /** Project/thread context for the <1 ms lingo snap pass. */
  lingo: LingoContext
  /** Called with the final combined message to auto-send. */
  onAutoSend(combined: string): void
  /** Surface dictation / download / empty-speech errors in `.composer__error`. */
  onError(message: string): void
}

export type ComposerDictation = {
  available: boolean
  phase: DictationPhase
  active: boolean
  variant: DictationVariant
  cancelling: boolean
  button: ReactNode
  /** Variant A overlay inside `.composer` (empty composer). */
  overlay: ReactNode
  /** Variant B joined ribbon above `.dock__box` (composer already has draft text). */
  ribbon: ReactNode
}

export function useComposerDictation({ resetKey, text, disabled, lingo, onAutoSend, onError }: UseComposerDictationOptions): ComposerDictation {
  const available = useDictationAvailable()
  const bridge: IosDictationBridge | undefined = available ? window.superego?.ios?.dictation : undefined

  const [phase, setPhase] = useState<DictationPhase>('idle')
  const [cancelling, setCancelling] = useState(false)
  const [duration, setDuration] = useState(0)
  const [bars, setBars] = useState<number[]>(REST_BARS)
  const [downloadProgress, setDownloadProgress] = useState<number | undefined>(undefined)

  // Keep latest callbacks & values in refs so async bridge replies never read stale closures.
  const latest = useRef({ text, disabled, lingo, onAutoSend, onError })
  latest.current = { text, disabled, lingo, onAutoSend, onError }

  const phaseRef = useRef<DictationPhase>('idle')
  const setPhaseSync = useCallback((next: DictationPhase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  const cancellingRef = useRef(false)
  const setCancellingSync = useCallback((next: boolean) => {
    cancellingRef.current = next
    setCancelling(next)
  }, [])

  const pointerActiveRef = useRef(false)
  const downTimeRef = useRef(0)
  const startXRef = useRef(0)
  const nativeStartedRef = useRef(false)
  type PendingAction = 'none' | 'cancel' | 'lock' | 'stop'
  const pendingActionRef = useRef<PendingAction>('none')
  const readPending = (): PendingAction => pendingActionRef.current
  const animPhaseRef = useRef(0)
  const mountedRef = useRef(true)
  const sessionRef = useRef(0)

  const reset = useCallback(() => {
    nativeStartedRef.current = false
    pendingActionRef.current = 'none'
    pointerActiveRef.current = false
    setCancellingSync(false)
    setDuration(0)
    setBars(REST_BARS)
    setDownloadProgress(undefined)
    setPhaseSync('idle')
  }, [setCancellingSync, setPhaseSync])

  const cancelRecording = useCallback(() => {
    sessionRef.current++
    const wasStarted = nativeStartedRef.current
    reset()
    if (wasStarted && bridge) {
      void bridge.cancel().catch((error) => {
        console.error('Cancelling dictation failed', error)
      })
    }
  }, [bridge, reset])

  const finishRecording = useCallback(async () => {
    if (!bridge) { reset(); return }
    const session = sessionRef.current
    pendingActionRef.current = 'none'
    pointerActiveRef.current = false
    setCancellingSync(false)
    setPhaseSync('transcribing')
    try {
      const result = await bridge.stop()
      if (!mountedRef.current || sessionRef.current !== session) return
      reset()
      const snapped = snapDictationLingo(result.text, latest.current.lingo).trim()
      if (!snapped) {
        latest.current.onError('No speech detected')
        return
      }
      const existing = latest.current.text.trim()
      const combined = existing ? `${existing} ${snapped}` : snapped
      latest.current.onAutoSend(combined)
    } catch (error) {
      if (!mountedRef.current || sessionRef.current !== session) return
      console.error('Stopping dictation failed', error)
      reset()
      latest.current.onError(error instanceof Error ? error.message : String(error))
    }
  }, [bridge, reset, setCancellingSync, setPhaseSync])

  const beginDictation = useCallback(async () => {
    if (!bridge) return
    const session = ++sessionRef.current
    pendingActionRef.current = 'none'
    nativeStartedRef.current = false
    setCancellingSync(false)
    setDuration(0)
    setBars(REST_BARS)
    setDownloadProgress(undefined)
    setPhaseSync('holding')

    try {
      const st = await bridge.status()
      if (!mountedRef.current || sessionRef.current !== session) return

      if (!st.ready) {
        setPhaseSync('preparing')
        setDownloadProgress(st.progress ?? 0)
        const prepared = await bridge.prepare()
        if (!mountedRef.current || sessionRef.current !== session) return
        if (!prepared.ready) {
          reset()
          latest.current.onError('Speech model is not ready.')
          return
        }
        // Download finished: if the user released while waiting, return to idle so they can start recording cleanly.
        if (!pointerActiveRef.current) {
          reset()
          return
        }
        setDownloadProgress(undefined)
        setPhaseSync('holding')
      }

      if (readPending() === 'cancel') {
        reset()
        return
      }

      const started = await bridge.start()
      if (!mountedRef.current || sessionRef.current !== session) {
        if (started.started) void bridge.cancel().catch(() => {})
        return
      }
      if (!started.started) {
        reset()
        latest.current.onError('Could not start dictation.')
        return
      }

      nativeStartedRef.current = true
      const pending = readPending()
      pendingActionRef.current = 'none'
      if (pending === 'cancel') {
        cancelRecording()
      } else if (pending === 'stop') {
        void finishRecording()
      } else if (pending === 'lock') {
        setPhaseSync('locked')
      }
    } catch (error) {
      if (!mountedRef.current || sessionRef.current !== session) return
      console.error('Starting dictation failed', error)
      reset()
      latest.current.onError(error instanceof Error ? error.message : String(error))
    }
  }, [bridge, cancelRecording, finishRecording, reset, setCancellingSync, setPhaseSync])

  // Subscribe to native iOS dictation events (level ticks, download progress, unexpected stop, errors).
  useEffect(() => {
    if (!bridge) return
    return bridge.onEvent((event) => {
      if (!mountedRef.current) return
      if (event.type === 'level') {
        if (phaseRef.current !== 'holding' && phaseRef.current !== 'locked') return
        animPhaseRef.current += 0.45
        setDuration(event.duration)
        setBars(barsForLevel(event.level, animPhaseRef.current))
      } else if (event.type === 'download') {
        if (phaseRef.current === 'preparing') {
          setDownloadProgress(Math.max(0, Math.min(1, event.progress)))
        }
      } else if (event.type === 'stopped') {
        if (phaseRef.current === 'holding' || phaseRef.current === 'locked') {
          reset()
          if (event.reason) latest.current.onError(event.reason)
        }
      } else if (event.type === 'error') {
        console.error('iOS dictation error:', event.message)
        if (phaseRef.current !== 'idle') reset()
        latest.current.onError(event.message)
      }
    })
  }, [bridge, reset])

  // Cancel active native recording on unmount or thread switch so the mic never stays hot or sends to the wrong thread.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (nativeStartedRef.current && bridge) {
        nativeStartedRef.current = false
        void bridge.cancel().catch(() => {})
      }
    }
  }, [bridge])
  const prevResetKey = useRef(resetKey)
  useEffect(() => {
    if (prevResetKey.current === resetKey) return
    prevResetKey.current = resetKey
    if (phaseRef.current !== 'idle') cancelRecording()
  }, [resetKey, cancelRecording])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    if (latest.current.disabled) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (phaseRef.current === 'transcribing' || phaseRef.current === 'preparing') return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)

    if (phaseRef.current === 'locked') {
      void finishRecording()
      return
    }

    pointerActiveRef.current = true
    downTimeRef.current = Date.now()
    startXRef.current = event.clientX
    void beginDictation()
  }, [beginDictation, finishRecording])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!pointerActiveRef.current || phaseRef.current !== 'holding') return
    const next = (event.clientX - startXRef.current) < -SLIDE_CANCEL_PX
    if (next !== cancellingRef.current) setCancellingSync(next)
  }, [setCancellingSync])

  const onPointerUp = useCallback(() => {
    if (!pointerActiveRef.current) return
    pointerActiveRef.current = false
    if (phaseRef.current !== 'holding') return

    const heldMs = Date.now() - downTimeRef.current
    if (cancellingRef.current) {
      if (nativeStartedRef.current) cancelRecording()
      else { pendingActionRef.current = 'cancel'; reset() }
    } else if (heldMs < HOLD_THRESHOLD_MS) {
      // Quick tap (<220 ms) → lock into hands-free recording.
      setPhaseSync('locked')
      if (!nativeStartedRef.current) pendingActionRef.current = 'lock'
    } else {
      // Held release → stop, transcribe, and auto-send.
      if (nativeStartedRef.current) void finishRecording()
      else { pendingActionRef.current = 'stop'; setPhaseSync('transcribing') }
    }
  }, [cancelRecording, finishRecording, reset, setPhaseSync])

  const onPointerCancel = useCallback(() => {
    if (!pointerActiveRef.current) return
    pointerActiveRef.current = false
    if (phaseRef.current === 'holding') {
      if (nativeStartedRef.current) cancelRecording()
      else { pendingActionRef.current = 'cancel'; reset() }
    }
  }, [cancelRecording, reset])

  const active = phase !== 'idle'
  const variant: DictationVariant = text.trim() ? 'above' : 'inside'

  const statusContent = active ? (
    <DictationStatus
      phase={phase}
      cancelling={cancelling}
      duration={duration}
      bars={bars}
      downloadProgress={downloadProgress}
      onCancel={cancelRecording}
    />
  ) : null

  const button = available ? (
    <button
      type="button"
      className={`composer__mic ${phase === 'holding' || phase === 'locked' ? 'is-recording' : ''} ${phase === 'holding' ? 'is-holding' : ''} ${cancelling ? 'is-cancelling' : ''}`}
      disabled={disabled || phase === 'transcribing' || phase === 'preparing'}
      aria-label={phase === 'locked' ? 'Stop recording' : phase === 'preparing' ? 'Downloading speech model' : phase === 'transcribing' ? 'Transcribing' : 'Dictate'}
      aria-pressed={phase === 'holding' || phase === 'locked'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {phase === 'locked' ? <StopIcon size={13} weight="fill" aria-hidden /> : <MicGlyph />}
    </button>
  ) : null

  return {
    available,
    phase,
    active,
    variant,
    cancelling,
    button,
    overlay: active && variant === 'inside' ? <div className={`dictation-inline ${cancelling ? 'is-cancelling' : ''}`}>{statusContent}</div> : null,
    ribbon: active && variant === 'above' ? <div className={`dock__join dictation-ribbon ${cancelling ? 'is-cancelling' : ''}`}>{statusContent}</div> : null,
  }
}

function MicGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="11" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <path d="M12 17v4" />
    </svg>
  )
}

function DictationStatus({ phase, cancelling, duration, bars, downloadProgress, onCancel }: {
  phase: DictationPhase
  cancelling: boolean
  duration: number
  bars: number[]
  downloadProgress: number | undefined
  onCancel(): void
}) {
  if (phase === 'preparing') {
    const pct = downloadProgress !== undefined ? Math.round(downloadProgress * 100) : undefined
    return (
      <div className="dictation__preparing" role="status" aria-live="polite">
        <span className="dictation__label">Downloading speech model…{pct !== undefined ? ` ${pct}%` : ''}</span>
        <span className="dictation__progress" aria-hidden="true">
          <span className="dictation__progress-fill" style={{ width: `${pct ?? 0}%` }} />
        </span>
      </div>
    )
  }

  if (phase === 'transcribing') {
    return (
      <div className="dictation__transcribing" role="status" aria-live="polite">
        <span className="dictation__shimmer">Transcribing…</span>
      </div>
    )
  }

  return (
    <>
      {phase === 'locked' && (
        <button type="button" className="dictation__cancel" aria-label="Cancel dictation" onClick={onCancel}>
          <XIcon size={12} aria-hidden />
        </button>
      )}
      <span className="dictation__dot" aria-hidden="true" />
      <span className="dictation__timer">{formatDuration(duration)}</span>
      <div className={`dictation__bars ${cancelling ? 'is-muted' : ''}`} aria-hidden="true">
        {bars.map((value, index) => (
          <span key={index} className="dictation__bar" style={{ height: `${cancelling ? 4 : Math.max(4, Math.round(4 + value * 18))}px` }} />
        ))}
      </div>
      {phase === 'holding' && (
        <span className={`dictation__hint ${cancelling ? 'is-danger' : ''}`}>
          {cancelling ? 'Release to cancel' : '← Slide to cancel'}
        </span>
      )}
    </>
  )
}
