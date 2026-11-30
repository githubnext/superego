// What the user sees of the agent in the page it drives: a pointer that glides to each target and rings on a click, and
// an outline on the element being acted on. Drawn in a world of the session's own (`Page.createIsolatedWorld`), as the
// element picker draws its own (picker.ts): a host in a closed shadow root, `aria-hidden` (so the accessibility tree
// leaves it out), never taking the pointer, above everything. Hidden while a screenshot is taken. The outline fades two
// seconds after the step; the pointer stays where it last acted while the agent has the page, so the user (and a still
// of the page) sees where it is, and goes with the session: the app removes the host as it ends (the run over, the page
// taken over: main/pages.ts), or after IDLE without a step. The host is an element in the page's own DOM all the same:
// its scripts can see it (a framework's hydration, a test counting `body`'s children) and so can DevTools. Accepted for
// now; a layer outside the page's DOM (the Overlay domain's highlight) would leave the page as it was.

/** The script, run once per world: it leaves `__superegoAgent` in the world's globals, for the calls below. */
import { AGENT_MARKS } from '@superego/protocol'

export const OVERLAY_SCRIPT = String.raw`(() => {
  if (globalThis.__superegoAgent) return true
  const ACCENT = '#2f7cf6'
  const host = document.createElement('${AGENT_MARKS}')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; contain: strict;'
  const root = host.attachShadow({ mode: 'closed' })
  root.innerHTML = '<style>'
    + ':host { all: initial }'
    + '.pointer { position: fixed; left: 0; top: 0; width: 22px; height: 22px; transform: translate(-100px, -100px); transition: transform 320ms cubic-bezier(.2,.8,.2,1), opacity 400ms; opacity: 0; filter: drop-shadow(0 1px 2px rgba(0,0,0,.35)); }'
    + '.pointer.on { opacity: 1 }'
    + '.ring { position: fixed; width: 28px; height: 28px; margin: -14px 0 0 -14px; border-radius: 50%; border: 2px solid ' + ACCENT + '; opacity: .9; animation: ring 520ms ease-out forwards; }'
    + '@keyframes ring { from { transform: scale(.4); opacity: .95 } to { transform: scale(1.6); opacity: 0 } }'
    + '.outline { position: fixed; border-radius: 6px; box-shadow: 0 0 0 2px ' + ACCENT + ', 0 0 0 5px rgba(47,124,246,.22); transition: opacity 300ms; opacity: 0 }'
    + '.outline.on { opacity: 1 }'
    + '@media (prefers-reduced-motion: reduce) { .pointer { transition: opacity 200ms } .ring { animation-duration: 1ms } }'
    + '</style>'
    + '<div class="outline"></div>'
    + '<svg class="pointer" viewBox="0 0 22 22"><path d="M3 2 L3 17 L7.2 13.2 L10 19.5 L12.6 18.4 L9.9 12.2 L15.5 12.2 Z" fill="' + ACCENT + '" stroke="white" stroke-width="1.5" stroke-linejoin="round"/></svg>'
  const pointer = root.querySelector('.pointer')
  const outline = root.querySelector('.outline')
  let fade
  const attach = () => { if (!host.isConnected) (document.body || document.documentElement).append(host) }
  let idle
  const later = () => {
    clearTimeout(fade)
    fade = setTimeout(() => outline.classList.remove('on'), 2000)
    clearTimeout(idle)
    idle = setTimeout(() => pointer.classList.remove('on'), 300000)
  }
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
  globalThis.__superegoAgent = {
    /** Glide to (x, y): resolves once it's there. */
    point(x, y) {
      attach()
      const first = !pointer.classList.contains('on')
      if (first) { pointer.style.transition = 'none'; pointer.style.transform = 'translate(' + (x + 40) + 'px,' + (y + 40) + 'px)'; pointer.getBoundingClientRect(); pointer.style.transition = '' }
      pointer.classList.add('on')
      pointer.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)'
      later()
      return new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : 340))
    },
    ring(x, y) {
      attach()
      const ring = document.createElement('div')
      ring.className = 'ring'
      ring.style.left = x + 'px'
      ring.style.top = y + 'px'
      root.append(ring)
      setTimeout(() => ring.remove(), 600)
      later()
    },
    outline(box) {
      attach()
      if (!box) { outline.classList.remove('on'); return }
      const pad = 3
      outline.style.left = (box.x - pad) + 'px'
      outline.style.top = (box.y - pad) + 'px'
      outline.style.width = (box.width + pad * 2) + 'px'
      outline.style.height = (box.height + pad * 2) + 'px'
      outline.classList.add('on')
      later()
    },
    /** Out of sight (for a screenshot), or back. */
    hide(hidden) { host.style.visibility = hidden ? 'hidden' : 'visible' },
  }
  return true
})()`

/** A call on the overlay, as an expression for its world. */
export const overlayCall = (method: 'point' | 'ring' | 'outline' | 'hide', ...args: unknown[]) =>
  `globalThis.__superegoAgent && globalThis.__superegoAgent.${method}(${args.map((a) => JSON.stringify(a)).join(', ')})`
