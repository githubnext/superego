# Superego on iPhone

Phase 1 is an XcodeGen project in `ios/`, not a new web client. Launch to a list of
saved instances, enter a Web access hostname or HTTPS origin, or tap a saved row.
Back returns to the picker. Swipe to remove a shortcut; that **does not revoke access**.
Revoke the device in the daemon's Web access settings. Addresses are saved on Connect,
not verified as Superego servers. Only enter an address you trust.

## Which fleet?

Start with **one reachable daemon**. On the iPhone connect Tailscale, then enter e.g.
`https://workbox.tail1ffbc8.ts.net` from Web access. Pair inside the page by code or,
where supported, approve the waiting tailnet device. Don't paste a `#pair=` link.
WKWebView uses its own persistent website data, not Safari's session. Loading the real
origin preserves the HttpOnly cookie, `/pair`, `/rpc` and WebSocket origin checks in
`packages/daemon/src/web.ts`. No custom headers, TLS exceptions or native secrets.

The native picker selects the server. The **existing web machine picker** already gets
`machines.watch` and `machines.changed` and routes `relay.call` and `relay.event` through
that server (`packages/app/src/renderer/web-bridge.ts`). Those entries can be SSH-only;
they aren't necessarily HTTPS addresses. No need to publish every machine. If that
server is down, pick another saved origin or manually add an independent HTTPS server.

- The iOS Tailscale VPN gives connectivity, not a supported peer-list API for other apps.
  [List devices](https://tailscale.com/api) (`GET /api/v2/tailnet/{tailnet}/devices`)
  gives inventory, not phone reachability, Web access ports or pairing. Even with an
  API key or [read-only device OAuth scope](https://tailscale.com/kb/1215/oauth-clients),
  we'd need explicit permission to check candidates and a reliable service identifier;
  a successful GET alone isn't one. If wanted later, keep client credentials on a
  trusted server, never in the app. No fleet probing or API access needed today.
- [tsnet](https://tailscale.com/kb/1244/tsnet) via gomobile means another node,
  login, state and network stack, plus getting WebKit traffic through it. Bonjour
  needs advertisement and local-network permission; LAN multicast isn't tailnet discovery.

## After approval

1. **External links.** Keep the selected origin in WebKit. Route user-initiated external
   HTTP(S) links, including new windows, to the system browser. Reject unsolicited redirects
   and arbitrary schemes. The scaffold blocks external top-level loads and popups instead.
2. **Keyboard and safe areas.** Test the composer, rotation, keyboard dismissal and home
   indicator on hardware first. Let SwiftUI size WebKit and the existing mobile viewport
   do the rest. Fix only measured gaps; never subtract keyboard height twice.
3. **Thread needs you.** Start with one personal daemon as the APNs provider, not a
   separate service. On opt-in, request permission and register with APNs. Bind refreshed
   tokens to an authenticated paired device and environment via a new daemon call. On
   transition to needs-input send one generic alert with an opaque routing ID; resolve it
   after reconnect and authentication. Remove registrations on revoke, opt-out or invalid
   token. No background socket. Requires push entitlement, signed provisioning and a
   [provider key on the server](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns).
   For TestFlight beyond personal use, keep that key on a small authenticated, rate-limited
   relay, **not on users' daemons**. TestFlight uses production APNs.

Defer incoming shares (extension, App Group and destination handling), haptics and Face ID
(no native keys yet). None of these bindings are installed in phase 1.

### Bridge boundary

`packages/app/src/renderer/index.tsx` installs `webBridge()` when `window.superego` is
absent. Don't inject an Electron substitute. Later register a `WKScriptMessageHandlerWithReply`
called `superegoIOS` and feature-detect `window.webkit?.messageHandlers?.superegoIOS`
in `webBridge()`. Negotiate `{v: 1, op: 'capabilities'}` via `postMessage` and expose
optional typed capabilities on `SuperegoBridge`, retaining `web: true` and all daemon RPC.
No handler means ordinary browser behavior. Native checks the sending web view, main frame,
exact selected HTTPS security origin (including port), allowed document and message schema
on every call. Never grant privileges to artifact pages, subframes or arbitrary pasted sites;
require explicit native consent for sensitive operations. Return structured errors, not JS strings.

## Build and run on a Mac

Install Xcode 16 or newer, select it in Xcode Settings → Locations, install an iOS simulator
runtime and create an iPhone simulator. From the repo root in a Mac checkout of this branch:

```sh
brew install xcodegen
cd ios
xcodegen generate
xcrun simctl list devices available
# Set this to the UUID of an available iPhone running iOS 17 or newer.
UDID='REPLACE_WITH_SIMULATOR_UUID'
open -a Simulator --args -CurrentDeviceUDID "$UDID"
xcrun simctl bootstatus "$UDID" -b
xcodebuild -project Superego.xcodeproj -scheme Superego -configuration Debug \
  -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath .build build
xcrun simctl install "$UDID" .build/Build/Products/Debug-iphonesimulator/Superego.app
xcrun simctl launch "$UDID" example.superego.iphone
```

For hardware, `open Superego.xcodeproj` after generation. Sign in to Xcode, select the
Superego target → Signing & Capabilities → automatic signing, pick your Team and a unique
bundle ID. Connect and trust the iPhone, enable Developer Mode, choose it as destination
and press ⌘R. Generated project edits disappear on regeneration; put permanent signing
choices in `project.yml`. No developer team is needed for Simulator.

Check on device: connect VPN, pair, open a relayed machine, type and dismiss the keyboard,
return to Instances, switch servers, relaunch and verify pairing persists. Try an unreachable
host and Retry. Simulator networking may differ from the phone's VPN. Linux checks do not
compile Swift, validate signing or exercise WebKit.
