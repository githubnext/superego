# The phone web app and the iPhone wrapper

The iPhone app (`ios/`, [ios-app.md](../ios-app.md)) is now a thin shell around the same page a phone gets from a
daemon's Web access: `index.html` and the React app, installable to the home screen as a PWA. This compares the two,
says which gaps to close and which way, and what the page should own so the wrapper stays thin.

Sources: `app/src/renderer/index.html` and `public/manifest.webmanifest`, `packages/app/src/renderer/viewport.ts`,
`app.css` (the phone bar), `themes.tsx` (theme-color), `web-bridge.ts` (`window.superego.ios`), `pair-gate.ts`, and
the wrapper's `ios/Sources`. Wrapper behaviour checked in the iOS 27.2 simulator (iPhone 17, 17e, Air) against the
built renderer served over HTTPS; the PWA's status bar wasn't re-run here, its behaviour is from `app.css`'s notes.

## Findings

### What the wrapper adds, and where the PWA stands

| Wrapper adds | PWA today | Could the PWA get it? |
| --- | --- | --- |
| **Edge to edge**, the page padding itself | Yes, the same code: `viewport-fit=cover`, `black-translucent`, `env(safe-area-inset-*)` throughout `app.css`, keyboard following in `viewport.ts` | Already has it. It needs more help than the wrapper: `viewport.ts` works around WebKit's standalone containing block missing the top inset (`standaloneFullHeight`), and `app.css` adds `--phone-top-extra` for iOS 26's status-bar blur |
| **Status bar follows the page** | Partly. Both read the same signal, `<meta name="theme-color">`, kept to `--superego-bg` by `themes.tsx`. On iOS 26 standalone the system draws a blur under the status bar and sets its text; before 26, `black-translucent` gives white text whatever the page | Nothing more a page can do: the status-bar style meta is read once, at install. The wrapper does it live, from WKWebView's `themeColor` |
| **One saved address, switching behind a quick action** | One origin per home-screen icon, by design; another daemon is another icon (each its own cookie jar, so its own paired device, `pair-gate.ts`) | Not as such: iOS doesn't offer manifest `shortcuts` to home-screen web apps. Nothing to close: within one daemon both have the same machine picker |
| **Native link handling** | Ordinary navigation: links and `window.open` leave the standalone app for Safari or its overlay | Already equivalent for the page: it uses plain anchors and `window.open` in both, and the wrapper hands those to iOS. No page code path differs |
| **Keyboard dismissal** (`window.superego.ios.dismissKeyboard`) | `document.activeElement.blur()` | Has it. And nothing in the renderer calls `window.superego.ios` today: `capabilities` and `dismissKeyboard` are exposed (`web-bridge.ts`) and answered (`Instance.swift`) but unused |

### Gaps worth noting the other way

- **Push.** Home-screen web apps on iOS 16.4+ can get Web Push (VAPID, sent by the daemon itself, no Apple key on
  users' daemons). WKWebView doesn't give an app's pages the Push API, so the wrapper needs the APNs design in
  ios-app.md, with its relay for anything beyond personal use. If push is wanted, this is the largest difference
  between the two, and it favours the PWA.
- **Install and update.** The PWA updates with the daemon and needs no TestFlight; the wrapper's native part needs a
  build per change. Another reason to keep that part small.
- **Pairing state.** Equivalent: the PWA's cookie jar is its own, the wrapper's WKWebView store is its own; neither
  shares Safari's.

### `data-ios-standalone` in the wrapper: no

It does two things, and neither applies:

1. `app.css` adds up to 12px above the phone bar (`--phone-top-extra`) to clear iOS 26's standalone status-bar blur,
   which fades out *below* the top inset (~81–95pt on a 62pt inset).
2. Nothing else: `viewport.ts`'s full-screen sizing reads `navigator.standalone` itself, not the attribute.

The wrapper's UIKit status bar draws no such blur. Under iOS 26+ WKWebView's scroll view does draw a top edge
effect, but it stays inside the inset: in the dark screenshot it darkens the page's ground from the top to about
58pt and is gone by 60pt, while the bar's buttons start at about 66pt. Setting the attribute would add a 12px band of
empty bar, double padding. `navigator.standalone` is unset in WKWebView, so today it's correctly off.

The risk is the name: it names a *host* while it means *"the system blurs below the top inset"*. If a later iOS gives
the wrapper the same blur, someone will set `data-ios-standalone` there and pick up any other standalone-only rule
added under that name by then.

### Risks of the two drifting

- **Double padding.** Safe areas must be applied once, by the page. The wrapper holds that with
  `.ignoresSafeArea()` and `contentInsetAdjustmentBehavior = .never`; any native inset, a SwiftUI
  `safeAreaInset`, a native toolbar, or `.automatic` insets would pad twice. Same for the keyboard: the page follows
  the visual viewport, so the wrapper must not resize the web view for the keyboard as well.
- **Host sniffing spreading.** Today the page tells hosts apart in two ways: `navigator.standalone` (viewport.ts,
  app.css) and `webkit.messageHandlers.superegoIOS` (web-bridge.ts). Rules keyed to hosts rather than effects are
  how the two drift.
- **Two ways to do one thing.** A native `dismissKeyboard` beside `blur()` is a second path that only the wrapper
  runs; if the page starts calling it, PWA and wrapper diverge in the one place it's used.
- **Untested host.** The phone look is tested as a narrow web window (`app/test/phone-look.mjs`); neither
  standalone quirk (missing top inset, status-bar blur) nor the wrapper's conditions (full containing block, no
  `navigator.standalone`) is simulated, so a fix for one can regress the other unseen.

## What the page should own

Everything visible and everything a phone does with it: safe areas and the keyboard (viewport.ts), the theme and
its `theme-color` (the status bar's only signal), navigation within the origin, pairing, the machine picker, and
closing the keyboard (`blur()`). The wrapper keeps: which origin, the origin checks and link policy, handing
external links to iOS, the status bar's style from `themeColor`, and the native first-run and failed-load screens.
Its rule: it never insets, resizes or decorates the page, and the bridge only offers what a page can't do itself.

## Recommended changes

The first four are done: `dismissKeyboard` removed (`blur()` closes the keyboard in the wrapper, checked in the iOS 27.2
simulator), the attribute renamed `data-status-blur`, `phone-look` screenshotting and checking both hosts, and the
wrapper's top edge effect hidden.

| Change | Size | Value |
| --- | --- | --- |
| **Drop the unused bridge ops or use them.** Check `blur()` closes the keyboard in the wrapper (it should: it ends editing in WebKit); if so remove `dismissKeyboard` (Swift, `web-bridge.ts`, `bridge.ts`, docs), keeping `window.superego.ios` and `capabilities` for when a real need comes | S | Medium: one code path, a smaller native surface to keep safe |
| **Name the blur by its effect.** `data-ios-standalone` → e.g. `data-status-blur`, still set from `navigator.standalone` only; note in `app.css` that the wrapper's edge effect stays inside the inset | S | Medium: keeps the wrapper from inheriting standalone rules by name |
| **Test both hosts' quirks.** In `phone-look.mjs`, a standalone variant (top inset missing from the containing block, the blur's extra) and a wrapper variant (full containing block, no `standalone`), so double padding shows in a screenshot | M | High: the drift above happens unseen today |
| **Hide or keep the wrapper's top edge effect on purpose.** It's iOS's, not the page's; decide (UIScrollView's iOS 26 `topEdgeEffect`) so the page alone draws its top in both hosts | S | Low–medium |
| **Choose Web Push for the PWA before building APNs for the wrapper** (or both through one daemon-side design) | L | High if push is wanted: no Apple key on daemons for the PWA |
