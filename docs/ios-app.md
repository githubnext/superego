# Superego on iPhone and iPad

The app is an XcodeGen project in `ios/`, not a new web client. It runs against **one**
Web access address: the first run asks for a hostname or HTTPS origin, and every launch
after goes straight into it, the page edge to edge. Other addresses are an advanced option,
in the **Addresses** sheet: long-press the app icon → Change Address (a Home Screen quick
action), or Change Address on the screen a failed load shows. There, tap a saved address to
switch (it becomes the one opened at launch), add one, or swipe to remove it; removing
**does not revoke access**. Revoke the device in the daemon's Web access settings.
Addresses are saved on Connect, not verified as Superego servers. Only enter an address you trust.

## Dictation Lab

Long-press the app icon → **Dictation Lab**, or open it from Addresses or the first-run
screen. No server or pairing required. Tap the download arrow beside a model to fetch
it from Hugging Face. Cancel during download, or use the model’s menu to remove it later.
New downloads are selected automatically. Use the switches to choose which models to run.
To compare Parakeet Ultra on the same recording, select both Q4_K_M (486 MB) and Q8_0 (740 MB).

Tap **Record**, allow microphone access and say a phrase. Stop or wait 30 seconds, then
**Compare selected models**. Each runs in turn on the same in-memory 16 kHz mono audio.
Compare the text, load time and inference time, or change the selection and run again.
Copy is manual. Nothing goes to the composer or server. Only model downloads need a network
connection. Clear, record again or close the lab to discard the clip and results. Cancel,
closing the lab or switching to another app stops the current comparison and skips the
remaining models. A model already loading finishes loading. During transcription the
decoder stops at its next cancellation check and discards the partial transcript.

On device, check denial and re-enabling the microphone in Settings, a call interrupting
recording, switching apps and dismissing mid-recording. The microphone should stop each
time. Try two downloaded models in airplane mode, then clear and compare a different clip.

## Which fleet?

Start with **one reachable daemon**. On the iPhone connect Tailscale, then enter e.g.
`https://workbox.tail1ffbc8.ts.net` from Web access. Pair inside the page by code or,
where supported, approve the waiting tailnet device. Don't paste a `#pair=` link.
WKWebView uses its own persistent website data, not Safari's session. Loading the real
origin preserves the HttpOnly cookie, `/pair`, `/rpc` and WebSocket origin checks in
`packages/daemon/src/web.ts`. No custom headers, TLS exceptions or native secrets.

The native address selects the server. The **existing web machine picker** already gets
`machines.watch` and `machines.changed` and routes `relay.call` and `relay.event` through
that server (`packages/app/src/renderer/web-bridge.ts`). Those entries can be SSH-only;
they aren't necessarily HTTPS addresses. No need to publish every machine. If that
server is down, switch to another saved origin or add an independent HTTPS server under Addresses.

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

## Native boundary

Normal same-origin navigation stays in the window. WebKit delegates hand external HTTP(S)
link taps and gesture-driven new windows (`window.open` included) to iOS. The system
browser or a registered universal-link app handles them. Automatic popups are disabled;
non-web schemes and external top-level redirects aren't opened. Embedded panes do not get
to launch apps. The web view fills the screen, ignoring every safe area, the keyboard's
included: the page has `viewport-fit=cover` and pads itself with `env(safe-area-inset-*)`,
and `viewport.ts` tracks WebKit’s visual viewport above the keyboard. Its scroll view adds
no automatic content insets (`contentInsetAdjustmentBehavior = .never`), so nothing is inset
twice, and allows interactive keyboard dismissal. The status bar stays, as in the home-screen
web app (`black-translucent`), the page running under it; its text is light or dark by the
page's ground: WKWebView's `themeColor`, the `<meta name="theme-color">` that `themes.tsx`
keeps to the theme's `--superego-bg`, light and dark (`underPageBackgroundColor` isn't
observable as the page changes). A UIKit scene hosts the SwiftUI views for that: SwiftUI's own
colour scheme would also change the page's `prefers-color-scheme`. iOS restores a scene session with the
delegate it was made with; one from build 1, a SwiftUI App, names SwiftUI's, which shows nothing and
asserts on leaving the foreground. The app delegate takes such a scene over as it connects. The page draws its own
top: the web view's iOS 26 top edge effect, a blur and darkening of its own under the status
bar, is hidden (`scrollView.topEdgeEffect`). The page doesn't get `data-status-blur`
(`navigator.standalone` is unset in WKWebView): its extra top padding is for the home-screen
web app's status-bar blur; in the app the bar already clears the status bar (checked in the
iOS 27.2 simulator). `phone-look` screenshots both hosts (`host-standalone-*`, `host-wrapper-*`)
and fails on the bar padded twice.

`packages/app/src/renderer/index.tsx` still installs `webBridge()` in the absence of
Electron's preload. The only addition is optional `window.superego.ios`, detected via
`webkit.messageHandlers.superegoIOS`. `await window.superego.ios?.capabilities()` answers
`['externalLinks', 'dictation']`. On-device dictation uses `dictation.status`,
`dictation.prepare`, `dictation.start`, `dictation.stop` and `dictation.cancel` against
the bundled default model (`parakeet-ultra-Q4_K_M`, kept warm in memory until backgrounding,
memory warning or 2 minutes idle), and streams download progress, ~20 Hz RMS levels and
automatic stop/error updates back via `superego-ios-dictation` `CustomEvent`s on `window`
(only while the root document is loaded). The bridge offers only what a page can't do itself: the page closes the
keyboard with `blur()`, which ends editing in the web view as in Safari. Calls use `{v: 1, op}` with `WKScriptMessageHandlerWithReply`.
The handler checks the web view, main frame, HTTPS origin including port, root document
and operation. There is no generic native command or URL opener. An address the user enters
is not proof of server identity: require independent approval before adding sensitive calls.
Older daemons still get native link handling; the JS API requires serving the updated UI.

## iPad

The same app, universal (`TARGETED_DEVICE_FAMILY: '1,2'`). On iPad it takes every orientation and
doesn't require full screen, so Split View, Slide Over and Stage Manager size its window freely; the
page lays itself out by the window's width (`media.ts`), as in a browser. The web view asks for the
mobile page (`preferredContentMode = .mobile`): an iPad web view otherwise asks for the desktop one,
posing as a Mac. The one 1024px universal AppIcon covers iPad's sizes.

## Push notifications (design only)

Start with one personal daemon as the APNs provider, not a
separate service. On opt-in, request permission and register with APNs. Bind refreshed
tokens to an authenticated paired device and environment via a new daemon call. On
transition to needs-input send one generic alert with an opaque routing ID; resolve it
after reconnect and authentication. Remove registrations on revoke, opt-out or invalid
token. No background socket. Requires push entitlement, signed provisioning and a
[provider key on the server](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns).
For TestFlight beyond personal use, keep that key on a small authenticated, rate-limited
relay, **not on users' daemons**. TestFlight uses production APNs.

## Mac setup

Use a current App Store Connect–accepted Xcode (26 or newer), select its Command Line
Tools in Xcode Settings → Locations, and sign in under Accounts with an Apple Developer
Program team that can sign and upload. Install the iOS platform and a simulator runtime.
From a Mac checkout of this branch:

```sh
brew install xcodegen
cd ios
cp -n Signing.example.xcconfig Signing.xcconfig
open -e Signing.xcconfig
```

Fill in these two lines, with no quotes:

- `DEVELOPMENT_TEAM =` the ten-character **Team ID** from developer.apple.com → Account →
  Membership details (not your Apple ID or App Store Connect issuer ID).
- `PRODUCT_BUNDLE_IDENTIFIER =` your permanent reverse-DNS identifier. Register it as an
  explicit App ID under Certificates, Identifiers & Profiles → Identifiers → + → App IDs → App.
  Use exactly the same identifier in App Store Connect. For Simulator only, a local unique
  identifier and blank team suffice.

Save the file. Both configurations use it; it and the generated project are ignored.
Run `xcodegen generate` in `ios/` now and after changing `project.yml` or adding files.
The AppIcon asset is the repo’s default iOS 1024px export flattened onto white.

### Run before uploading

```sh
xcrun simctl list devices available
# Set this to the UUID of an available iPhone running iOS 17 or newer.
UDID='REPLACE_WITH_SIMULATOR_UUID'
open -a Simulator --args -CurrentDeviceUDID "$UDID"
xcrun simctl bootstatus "$UDID" -b
xcodebuild -project Superego.xcodeproj -scheme Superego -configuration Debug \
  -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath .build build
xcrun simctl install "$UDID" .build/Build/Products/Debug-iphonesimulator/Superego.app
APP=.build/Build/Products/Debug-iphonesimulator/Superego.app
xcrun simctl launch "$UDID" "$(plutil -extract CFBundleIdentifier raw "$APP/Info.plist")"
```

For hardware, `open Superego.xcodeproj`, connect and trust the iPhone, enable Developer
Mode, choose it as destination and press ⌘R. Check automatic signing shows the right team.
Connect Tailscale on the phone, pair, open a relayed machine, type, rotate and dismiss the
keyboard. Check the composer clears the keyboard and home indicator without a second gap.
Check the page runs under the status bar and home indicator with its own padding, and the
status bar text reads in light and dark. Tap a web link and a new-window link; return and
check the thread is intact. Try a failed load and Retry, switch addresses from the icon's
Change Address, relaunch into the chosen one and verify pairing persists. Simulator networking
may differ from the phone VPN: the simulator may not reach `*.ts.net` addresses at all.
On iPad (an iPad mini and an 11" and 13" iPad Pro or Air simulator), also turn it through all four
orientations, open it in Split View at a third, a half and two thirds, in Slide Over and in a Stage Manager window
resized by its corner, and check the page fills the window with the composer above the on-screen keyboard, the
floating keyboard and a hardware keyboard. Linux checks do not compile Swift or exercise WebKit.

### TestFlight

1. App Store Connect → Apps → + → New App. Select iOS, an available name, primary language,
   the explicit bundle ID above, a unique internal SKU and the appropriate user access.
   Create the record before uploading. An Account Holder, Admin or App Manager can create it.
2. For each subsequent upload increment `CURRENT_PROJECT_VERSION` in `project.yml` and
   regenerate. `MARKETING_VERSION` is the user-facing version. Choose **one** upload path:
   - Xcode: select Superego and Any iOS Device (arm64), Product → Archive. In Organizer
     select the archive → Distribute App → App Store Connect → Upload, use automatic signing,
     review validation and upload. Don't use TestFlight Internal Only if external testing is planned.
   - CLI: from `ios/`, use the signed-in Xcode account. `ExportOptions.plist` requests
     automatic signing, App Store Connect **upload** and no build-number changes. The team
     comes from the archive. No separate IPA uploader or credentials file is needed.

```sh
mkdir -p .build
xcodebuild -project Superego.xcodeproj -scheme Superego -configuration Release \
  -destination 'generic/platform=iOS' -allowProvisioningUpdates \
  -archivePath "$PWD/.build/Superego.xcarchive" archive &&
xcodebuild -exportArchive -archivePath "$PWD/.build/Superego.xcarchive" \
  -exportOptionsPlist ExportOptions.plist -exportPath "$PWD/.build/upload" \
  -allowProvisioningUpdates
```

3. Wait for processing in App Store Connect → TestFlight. The app declares no non-exempt
   encryption (`ITSAppUsesNonExemptEncryption`), so there's no export compliance question.
   Add the build to an internal group and invite testers. Install via TestFlight.
   For external testers supply beta details, contact and working reviewer access to a test
   instance, then submit for Beta App Review. Don't give reviewers personal tailnet access.
   For an isolated review VM behind HTTPS (`web.host`), set `SUPEREGO_WEB_PAIR_CODE` on the
   daemon (at least 8 letters/digits, e.g. `ABCD-EFGH`) so reviewers can pair with a static
   code that does not expire after 5 minutes.
