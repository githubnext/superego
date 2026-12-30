import SwiftUI
import WebKit

/// One Web access instance: its page, or why it couldn't load.
struct Instance: View {
    let origin: URL
    let shell: Shell
    @State private var failure: String?
    @State private var linkError: String?

    var body: some View {
        if let failure {
            ContentUnavailableView {
                Label("Couldn’t open Superego", systemImage: "network.slash")
            } description: {
                Text(origin.address + "\n" + failure)
            } actions: {
                Button("Retry") { self.failure = nil }
                    .buttonStyle(.borderedProminent)
                Button("Change Address") { shell.sheet = .addresses }
            }
            .onAppear { shell.dark = nil }
        } else {
            // Edge to edge: the page pads itself with env(safe-area-inset-*) (viewport-fit=cover), and follows the
            // visual viewport above the keyboard, so SwiftUI keeps no safe area or keyboard inset of its own.
            Page(origin: origin, dark: { shell.dark = $0 }, linkFailed: { linkError = $0 }, failed: { message in
                NSLog("Superego: %@", message)
                failure = message
            })
            .ignoresSafeArea()
            .alert("Couldn’t open link", isPresented: Binding(
                get: { linkError != nil }, set: { if !$0 { linkError = nil } }
            )) { Button("OK", role: .cancel) {} } message: { Text(linkError ?? "") }
        }
    }
}

private struct Page: UIViewRepresentable {
    let origin: URL
    let dark: (Bool?) -> Void
    let linkFailed: (String) -> Void
    let failed: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(page: self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "superegoIOS")
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        // The page as on an iPhone, on an iPad too: an iPad web view otherwise asks for desktop sites, posing as a Mac
        // and scaling the page to fit. The page lays itself out by its width alone (media.ts), at any window's size.
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        let view = WKWebView(frame: .zero, configuration: configuration)
        // No automatic insets: env(safe-area-inset-*) reports the real ones and the page applies them once.
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .interactive
        // No top edge effect: on iOS 26+ the scroll view would blur and darken the page under the status bar by itself,
        // which only this host does. The page draws its own top, its bar's ground and padding (app.css), the same here
        // as in a browser; the home-screen web app's status-bar blur, which a page can't turn off, is the one it pads
        // for (data-status-blur), and this host doesn't set that.
        if #available(iOS 26.0, *) { view.scrollView.topEdgeEffect.isHidden = true }
        // Before the first paint, the system's ground rather than white.
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        view.uiDelegate = context.coordinator
        view.navigationDelegate = context.coordinator
        context.coordinator.attach(view)
        view.load(URLRequest(url: origin))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.teardown()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        private let page: Page
        private weak var view: WKWebView?
        private var ground: NSKeyValueObservation?
        private var dictation: DictationBridge?
        init(page: Page) { self.page = page }

        func teardown() {
            _ = dictation?.cancel()
            dictation = nil
        }

        private func dictationBridge() -> DictationBridge {
            if let dictation { return dictation }
            let bridge = DictationBridge { [weak self] detail in
                self?.emitDictationEvent(detail)
            }
            dictation = bridge
            return bridge
        }

        // The page's ground sets the status bar's style: its theme-color, which themes.tsx keeps to the theme's
        // --superego-bg for light and for dark. None yet: the system's style, as the page follows the system.
        func attach(_ view: WKWebView) {
            self.view = view
            ground = view.observe(\.themeColor, options: [.initial, .new]) { [weak self] view, _ in
                var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
                let known = view.themeColor?.resolvedColor(with: view.traitCollection)
                    .getRed(&red, green: &green, blue: &blue, alpha: &alpha) ?? false
                let dark: Bool? = known ? 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5 : nil
                DispatchQueue.main.async { self?.page.dark(dark) }
            }
        }

        // The instance's own origin: HTTPS, its host and port.
        private func isSameOrigin(scheme: String?, host: String?, port: Int?) -> Bool {
            scheme?.lowercased() == "https" && host?.lowercased() == page.origin.host &&
                (port ?? 443) == (page.origin.port ?? 443)
        }

        private func isSameOrigin(_ url: URL?) -> Bool { isSameOrigin(scheme: url?.scheme, host: url?.host, port: url?.port) }

        // The instance's root document: where the app runs, and the only one the bridge answers.
        private func isRoot(_ url: URL?) -> Bool { isSameOrigin(url) && url?.path == "/" }

        private func isRoot(_ frame: WKFrameInfo) -> Bool {
            let security = frame.securityOrigin
            return frame.isMainFrame && isRoot(frame.request.url) &&
                isSameOrigin(scheme: security.protocol, host: security.host, port: security.port == 0 ? nil : security.port)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            guard let view, message.webView === view, isRoot(message.frameInfo), isRoot(view.url),
                  let request = message.body as? [String: Any], request["v"] as? Int == 1,
                  let op = request["op"] as? String else {
                NSLog("Superego: rejected iOS bridge request")
                replyHandler(nil, "Invalid iOS bridge request")
                return
            }
            switch op {
            // Only what a page can't do itself: the page closes the keyboard by blur(), as in a browser.
            case "capabilities": replyHandler(["externalLinks", "dictation"], nil)
            default:
                if op.hasPrefix("dictation."), dictationBridge().handle(op, replyHandler: replyHandler) { return }
                NSLog("Superego: unknown iOS bridge operation")
                replyHandler(nil, "Unsupported iOS operation")
            }
        }

        private func emitDictationEvent(_ detail: [String: Any]) {
            guard let view, isRoot(view.url),
                  let data = try? JSONSerialization.data(withJSONObject: detail),
                  let json = String(data: data, encoding: .utf8) else { return }
            view.evaluateJavaScript("window.dispatchEvent(new CustomEvent('superego-ios-dictation', { detail: \(json) }))") { _, error in
                if let error {
                    NSLog("Superego: failed to dispatch dictation event: %@", error.localizedDescription)
                }
            }
        }

        // Hands a web link from the instance's own page to iOS; anything else is refused.
        private func openLink(_ action: WKNavigationAction) {
            // WebKit gates window.open on a user gesture; these requests can have type .other.
            guard isRoot(action.sourceFrame), action.navigationType == .linkActivated || action.targetFrame == nil,
                  let url = action.request.url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  url.host != nil, url.user == nil, url.password == nil else {
                NSLog("Superego: blocked navigation")
                // Nothing loaded yet: the address itself redirected away.
                if view?.url == nil { page.failed("The address redirects outside this instance.") }
                else { page.linkFailed("Only web links from the selected instance can open here.") }
                return
            }
            UIApplication.shared.open(url) { opened in
                if !opened {
                    NSLog("Superego: iOS couldn’t open the link")
                    self.page.linkFailed("iOS couldn’t open this link.")
                }
            }
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            openLink(action)
            return nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // New windows go through the UI delegate. Leave embedded panes alone.
            if action.targetFrame?.isMainFrame == true && !isSameOrigin(action.request.url) {
                decisionHandler(.cancel)
                openLink(action)
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if response.isForMainFrame, let http = response.response as? HTTPURLResponse,
               !isSameOrigin(http.url) || http.statusCode >= 400 {
                decisionHandler(.cancel)
                page.failed("Unexpected response: HTTP \(http.statusCode).")
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            report(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            report(error)
        }

        private func report(_ error: Error) {
            if (error as? URLError)?.code != .cancelled { page.failed(error.localizedDescription) }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            _ = dictation?.cancel()
            page.failed("The web view stopped running.")
        }
    }
}
