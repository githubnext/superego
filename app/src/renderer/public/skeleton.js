// Before anything is drawn (index.html runs it in its head, before the body): the skeleton's sidebar as this window
// has it, so the app takes its place without a shift. Open at the width the app's setting keeps (app.sidebar.width,
// which the main process puts in the window's address as `sidebar`), held to the window's share as sidebar-width.ts
// holds it; collapsed to its column or hidden as the window last left it (its `sidebar` state, local-state.ts: its
// own, or the window it was opened from, in `seed`). Nothing to read (a phone, a browser), it's as the app's defaults.
;(() => {
  const address = new URLSearchParams(location.search)
  const id = address.get('window')
  let kept = null
  try {
    kept = JSON.parse(address.get('seed') ?? '{}').sidebar ?? localStorage.getItem(id ? `superego.window.${id}.sidebar` : 'superego.sidebar')
  } catch { /* the defaults */ }
  let shown = 'open'
  try { shown = JSON.parse(kept ?? '"open"') } catch { /* open */ }
  // Too tight for the whole desktop (media.ts's TIGHT), an open sidebar starts collapsed (sidebar-mode.ts).
  if (shown === 'open' && innerWidth >= 900 && innerWidth < 1200) shown = 'collapsed'
  const asked = Number(address.get('sidebar')) || 232
  const widest = Math.max(180, Math.min(420, Math.floor(innerWidth * 0.4)))
  const width = shown === 'hidden' ? 0 : shown === 'collapsed' ? 52 : Math.min(widest, Math.max(180, Math.round(asked)))
  const root = document.documentElement
  root.dataset.skeletonSide = shown === 'hidden' || shown === 'collapsed' ? shown : 'open'
  root.style.setProperty('--skeleton-side', `${width}px`)
})()
