import SwiftUI
import WebKit

struct InstanceWindow: View {
    let origin: URL
    @State private var failure: String?

    @State private var blocked = false

    var body: some View {
        if let failure {
            ContentUnavailableView {
                Label("Couldn’t open Superego", systemImage: "network.slash")
            } description: {
                Text(failure)
            } actions: {
                Button("Retry") { self.failure = nil }
            }
        } else {
            WindowPage(origin: origin, blocked: $blocked) { message in
                NSLog("Superego: %@", message)
                failure = message
            }
            .alert("External links and new windows aren’t supported yet.", isPresented: $blocked) {
                Button("OK", role: .cancel) {}
            }
        }
    }
}

private struct WindowPage: UIViewRepresentable {
    let origin: URL
    @Binding var blocked: Bool
    let fail: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(page: self) }

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: origin))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let page: WindowPage
        init(page: WindowPage) { self.page = page }

        private func matches(_ url: URL?) -> Bool {
            guard let url else { return false }
            return url.scheme?.lowercased() == "https" && url.host?.lowercased() == page.origin.host &&
                (url.port ?? 443) == (page.origin.port ?? 443)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // Leave embedded panes alone, but don't replace the chosen instance with another site.
            if let frame = action.targetFrame, !frame.isMainFrame || matches(action.request.url) {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
                if webView.url == nil {
                    page.fail("The address redirects outside this instance.")
                } else {
                    NSLog("Superego: blocked external navigation or new window")
                    page.blocked = true
                }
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
