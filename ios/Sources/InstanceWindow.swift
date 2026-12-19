import SwiftUI
import WebKit

struct InstanceWindow: View {
    let origin: URL
    @EnvironmentObject private var shell: Shell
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
                Button("Change Address") { shell.addresses = true }
            }
            .onAppear { shell.dark = nil }
        } else {
            // Edge to edge: the page pads itself with env(safe-area-inset-*) (viewport-fit=cover), and follows the
            // visual viewport above the keyboard, so SwiftUI keeps no safe area or keyboard inset of its own.
            WindowPage(origin: origin, linkError: $linkError, dark: { shell.dark = $0 }) { message in
                NSLog("Superego: %@", message)
                failure = message
            }
            .ignoresSafeArea()
            .alert("Couldn’t open link", isPresented: Binding(
                get: { linkError != nil }, set: { if !$0 { linkError = nil } }
            )) { Button("OK", role: .cancel) {} } message: { Text(linkError ?? "") }
        }
    }
}

private struct WindowPage: UIViewRepresentable {
    let origin: URL
    @Binding var linkError: String?
    let dark: (Bool?) -> Void
    let fail: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(page: self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "superegoIOS")
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        // No automatic insets: env(safe-area-inset-*) reports the real ones and the page applies them once.
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .interactive
        // Before the first paint, the system's ground rather than white.
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        context.coordinator.followGround(of: view)
        view.uiDelegate = context.coordinator
        context.coordinator.view = view
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: origin))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        weak var view: WKWebView?
        let page: WindowPage
        private var ground: NSKeyValueObservation?
        init(page: WindowPage) { self.page = page }

        // The page's ground sets the status bar's style: its theme-color, which themes.tsx keeps to the theme's
        // --superego-bg for light and for dark. None yet: the system's style, as the page follows the system.
        func followGround(of view: WKWebView) {
            ground = view.observe(\.themeColor, options: [.initial, .new]) { [weak self] view, _ in
                var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
                let known = view.themeColor?.resolvedColor(with: view.traitCollection)
                    .getRed(&red, green: &green, blue: &blue, alpha: &alpha) ?? false
                let dark: Bool? = known ? 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5 : nil
                DispatchQueue.main.async { self?.page.dark(dark) }
            }
        }

        private func matches(_ url: URL?) -> Bool {
            guard let url else { return false }
            return url.scheme?.lowercased() == "https" && url.host?.lowercased() == page.origin.host &&
                (url.port ?? 443) == (page.origin.port ?? 443)
        }

        private func isWindow(_ frame: WKFrameInfo) -> Bool {
            let security = frame.securityOrigin
            return frame.isMainFrame && security.protocol == "https" && security.host.lowercased() == page.origin.host &&
                (security.port == 0 ? 443 : security.port) == (page.origin.port ?? 443) &&
                matches(frame.request.url) && frame.request.url?.path == "/"
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            guard let view, message.webView === view, isWindow(message.frameInfo),
                  matches(view.url), view.url?.path == "/", let request = message.body as? [String: Any],
                  request["v"] as? Int == 1, let op = request["op"] as? String else {
                NSLog("Superego: rejected iOS bridge request")
                replyHandler(nil, "Invalid iOS bridge request")
                return
            }
            switch op {
            case "capabilities": replyHandler(["externalLinks", "dismissKeyboard"], nil)
            case "dismissKeyboard": replyHandler(view.endEditing(true), nil)
            default:
                NSLog("Superego: unknown iOS bridge operation")
                replyHandler(nil, "Unsupported iOS operation")
            }
        }

        private func openLink(_ action: WKNavigationAction) {
            // WebKit gates window.open on a user gesture; these requests can have type .other.
            guard isWindow(action.sourceFrame), action.navigationType == .linkActivated || action.targetFrame == nil,
                  let url = action.request.url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  url.host != nil, url.user == nil, url.password == nil else {
                NSLog("Superego: blocked navigation")
                if view?.url == nil { page.fail("The address redirects outside this instance.") }
                else { page.linkError = "Only web links from the selected instance can open here." }
                return
            }
            UIApplication.shared.open(url) { opened in
                if !opened {
                    NSLog("Superego: iOS couldn’t open the link")
                    self.page.linkError = "iOS couldn’t open this link."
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
            if action.targetFrame?.isMainFrame == true && !matches(action.request.url) {
                decisionHandler(.cancel)
                openLink(action)
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if response.isForMainFrame, let http = response.response as? HTTPURLResponse,
               !matches(http.url) || http.statusCode >= 400 {
                decisionHandler(.cancel)
                page.fail("Unexpected response: HTTP \(http.statusCode).")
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
            if (error as? URLError)?.code != .cancelled { page.fail(error.localizedDescription) }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            page.fail("The web view stopped running.")
        }
    }
}
