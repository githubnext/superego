// The controls over a page the agent drives (Take over, Stop), drawn alike in two places: over the page itself, in a
// view of the app's own (main/driving-controls.ts), and under it in the window (renderer/web-view.tsx), where they show
// as the page gives way to a still of it, and where the keyboard and screen readers find them.

/** How a window has them now, sent with its page's place (`WebViewRect.controls`). */
export type DrivingControlsLook = {
  /** The theme's accent and the text on it, as computed colours. */
  accent: string
  text: string
  /** A narrow window's, taller for a finger. */
  narrow: boolean
  /** The page has no room for their words. */
  tight: boolean
  /** The one with the window's keyboard, whose ring is drawn over the page. */
  focus?: DrivingControl
}
export type DrivingControl = 'take' | 'stop'

/** Between them and the page's foot. */
export const CONTROLS_MARGIN = 14
/** A page narrower than this has them without their words. */
export const CONTROLS_ROOM = 320
/** What their view's preload (preload/driving-controls.ts) and the main process say to each other. */
export const DRIVING_CONTROLS = 'superego:driving-controls'

const icon = (path: string, size: number) => `<svg width="${size}" height="${size}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg>`
const CURSOR = 'M220.49,207.8,207.8,220.49a12,12,0,0,1-17,0l-56.57-56.57L115,214.08l-.13.33A15.84,15.84,0,0,1,100.26,224l-.78,0a15.82,15.82,0,0,1-14.41-11L32.8,52.92A15.95,15.95,0,0,1,52.92,32.8L213,85.07a16,16,0,0,1,1.41,29.8l-.33.13-50.16,19.27,56.57,56.56A12,12,0,0,1,220.49,207.8Z'
const STOP = 'M216,56V200a16,16,0,0,1-16,16H56a16,16,0,0,1-16-16V56A16,16,0,0,1,56,40H200A16,16,0,0,1,216,56Z'

/** What's in them. */
export const CONTROLS_HTML = `${icon(CURSOR, 15)}<span class="driving-controls__words" role="status">Agent is driving</span>`
  + `<button type="button" class="driving-controls__take" data-control="take">Take over</button>`
  + `<button type="button" class="driving-controls__stop" data-control="stop" aria-label="Stop the agent" title="Stop the agent">${icon(STOP, 12)}</button>`

/** Their styles. No shadow past their edge: the view over the page is no larger than they are, so clicks beside them are the page's. */
export const CONTROLS_CSS = `
.driving-controls {
  box-sizing: border-box; display: inline-flex; align-items: center; gap: 8px; min-height: 38px; padding: 5px 6px 5px 14px; border-radius: 999px;
  background: var(--driving-accent); color: var(--driving-text); box-shadow: inset 0 0 0 .5px rgb(0 0 0 / .18);
  font: 600 13px/1.45 var(--superego-font, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); white-space: nowrap;
  -webkit-font-smoothing: antialiased; user-select: none; cursor: default; animation: driving-controls-in .2s ease-out;
}
.driving-controls svg { flex: none; display: block; }
.driving-controls button { box-sizing: border-box; margin: 0; border: 0; border-radius: 999px; font: inherit; font-weight: 500; cursor: default; }
.driving-controls__take { min-height: 26px; padding: 3px 12px; background: #fff; color: #262628; }
.driving-controls__take:hover { background: #f0f0f0; }
.driving-controls__stop { flex: none; display: grid; place-items: center; width: 26px; height: 26px; padding: 0; background: none; color: inherit; }
.driving-controls__stop:hover { background: rgb(255 255 255 / .2); }
.driving-controls button:is(:focus-visible, .is-focused) { outline: 2px solid var(--driving-text); outline-offset: 1px; }
.driving-controls.is-narrow { min-height: 46px; }
.driving-controls.is-narrow .driving-controls__take { min-height: 34px; }
.driving-controls.is-narrow .driving-controls__stop { width: 34px; height: 34px; }
.driving-controls.is-tight .driving-controls__words { display: none; }
@keyframes driving-controls-in { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .driving-controls { animation: none; } }
`

/** Give `el` (`.driving-controls`) its size for the page and window it's in. */
export function sizeControls(el: HTMLElement, { narrow, tight }: Pick<DrivingControlsLook, 'narrow' | 'tight'>) {
  el.classList.toggle('is-narrow', narrow)
  el.classList.toggle('is-tight', tight)
}

/** The control pressed at `target`, if one was. */
export function controlAt(target: EventTarget | null): DrivingControl | undefined {
  const control = target instanceof Element ? target.closest<HTMLElement>('[data-control]')?.dataset.control : undefined
  return control === 'take' || control === 'stop' ? control : undefined
}
