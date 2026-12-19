// The window's height as what's visible of it: on a phone, above the on-screen keyboard. iOS doesn't shrink the page for
// the keyboard; it slides the page up under the status bar instead, by however far it judges the focused field needs,
// and the fixed bar at the top goes with it. Sized to what's visible (`--superego-viewport-height`, on the root, read
// by styles.css and app.css), the page fits above the keyboard with its composer at the foot, and it's kept at the top.
// While the keyboard is up (`:root[data-keyboard]`), the page's foot is the keyboard's top, not the screen's edge: no
// room is kept there for the home indicator (app.css).
// When the keyboard is down on a regular browser, `--superego-viewport-height` is unset so CSS falls back to `100%` /
// `100dvh`. On an iOS home-screen app (`navigator.standalone`, `viewport-fit=cover`, `black-translucent`), WebKit's
// Initial Containing Block (`100%`, `100dvh`, `position: fixed; inset: 0`) omits the top safe area (~62px on iPhone 16
// Pro) EVEN when `visualViewport.height` reports the full screen height (874px), or after a transient full-height
// reading. Left unset, CSS falls back to the truncated 812px ICB so the app, drawer, scrim and composer all stop 62px
// short of the screen's foot; and when `visualViewport.height` itself omits those 62px, the keyboard-up height also
// leaves a 62px gap above the keyboard. For a full-screen standalone PWA (whose width matches `screen.width` or
// `screen.height`, which stay in portrait order on iOS, and whose tallest visual viewport is within a safe area of the
// full screen height), we explicitly set `--superego-viewport-height` to the full screen height at rest and add any
// visual-viewport safe-area deficit back while the keyboard is up.
// iOS reveals a field it focuses by sliding the page, not the box the field scrolls in: that box may not scroll yet,
// with the keyboard still down. Put back at the top and shrunk, the page can hide the field under its box's new foot
// (a dialog's prompt), so once it has shrunk the box scrolls to bring the field back into sight.

/** Taller than any bar a browser shows or hides as it scrolls: a window this much shorter than it was has a keyboard over it. */
const KEYBOARD = 120
/** Upper bound on a top-safe-area omission (Dynamic Island is ~62px); larger gaps mean a non-full-screen window. */
const MAX_SAFE_AREA_DEFICIT = 100

/**
 * The screen's full CSS height in an iOS standalone home-screen app whose window spans the screen's width, else 0.
 * Matching `width` against `screen.width` / `screen.height` (which iOS keeps in portrait order even when rotated)
 * excludes iPad Split View / Slide Over so only full-screen standalone PWAs get explicit full-screen sizing.
 */
function standaloneFullHeight(width: number): number {
  const nav = window.navigator as { standalone?: boolean } | undefined
  if (!nav?.standalone) return 0
  const s = window.screen
  if (!s || !s.width || !s.height) return 0
  if (Math.abs(width - s.width) <= 2) return s.height
  if (Math.abs(width - s.height) <= 2) return s.width
  return 0
}

/** Follows the visible part of the window into `--superego-viewport-height`, and keeps the page scrolled to its top. */
export function followViewport() {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement
  // The tallest the window has been at its width: turned, or resized, it starts again.
  let width = 0
  let tallest = 0
  let last = 0
  const follow = () => {
    const standalone = Boolean((window.navigator as { standalone?: boolean } | undefined)?.standalone)
    // The system blurs under the status bar past its inset in a home-screen web app only (app.css), not in the iPhone app.
    root.toggleAttribute('data-status-blur', standalone)
    // Pinched in (a desktop browser), what's visible is smaller but the window isn't: scale it back up.
    const height = Math.round(viewport.height * viewport.scale)
    if (window.innerWidth !== width) { width = window.innerWidth; tallest = 0 }
    tallest = Math.max(tallest, height)
    const full = standaloneFullHeight(width)
    const rawDeficit = full > tallest ? full - tallest : 0
    // Only a top-safe-area-sized omission (<= 100px); larger gaps mean a non-full-screen window (e.g. iPad Stage Manager).
    const fullScreen = full > 0 && rawDeficit <= MAX_SAFE_AREA_DEFICIT
    const deficit = fullScreen ? rawDeficit : 0
    const keyboard = tallest - height > KEYBOARD
    if (keyboard) root.style.setProperty('--superego-viewport-height', `${height + deficit}px`)
    else if (fullScreen) root.style.setProperty('--superego-viewport-height', `${full}px`)
    else root.style.removeProperty('--superego-viewport-height')
    root.toggleAttribute('data-keyboard', keyboard)
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0)
    if (height < last && document.activeElement instanceof HTMLElement) reveal(document.activeElement)
    last = height
  }
  viewport.addEventListener('resize', follow)
  viewport.addEventListener('scroll', follow)
  window.addEventListener?.('resize', follow)
  follow()
  return () => {
    viewport.removeEventListener('resize', follow)
    viewport.removeEventListener('scroll', follow)
    window.removeEventListener?.('resize', follow)
  }
}

/** Scrolls the nearest box that scrolls around `field` (if any) just far enough to show it, its top first if it's taller. */
function reveal(field: HTMLElement) {
  for (let box = field.parentElement; box && box !== document.body; box = box.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(box).overflowY)) continue
    const inside = field.getBoundingClientRect()
    const around = box.getBoundingClientRect()
    if (inside.top < around.top) box.scrollTop -= around.top - inside.top
    else if (inside.bottom > around.bottom) box.scrollTop += Math.min(inside.bottom - around.bottom, inside.top - around.top)
    return
  }
}
