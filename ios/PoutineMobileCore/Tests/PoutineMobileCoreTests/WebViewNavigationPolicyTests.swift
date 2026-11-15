import Foundation
import Testing
@testable import PoutineMobileCore

// SEC-1 / SEC-2: the iOS WebView stays on the app origin; a frame cannot navigate away.

private func url(_ raw: String) -> URL {
  guard let url = URL(string: raw) else { preconditionFailure("bad test URL \(raw)") }
  return url
}

private let appOrigins = [url("capacitor://localhost")]

private func decide(_ raw: String, mainFrame: Bool, origins: [URL] = appOrigins) -> WebViewNavigationDecision {
  WebViewNavigationPolicy.decide(url: url(raw), isMainFrame: mainFrame, appOrigins: origins)
}

@Test func appOriginNavigationsLoadInTheWebView() {
  #expect(decide("capacitor://localhost/index.html", mainFrame: true) == .allow)
  #expect(decide("capacitor://localhost/index.html", mainFrame: false) == .allow)
  #expect(decide("capacitor://localhost/extra.html", mainFrame: false) == .deny)
  #expect(decide("about:blank", mainFrame: true) == .allow)
  #expect(decide("about:srcdoc", mainFrame: false) == .allow)
  #expect(decide("blob:capacitor://localhost/6f1c3c3e-1111-4222-8333-944455556666", mainFrame: false) == .allow)
  // The dev live-reload server is an app origin too, but only when configured.
  let live = [url("capacitor://localhost"), url("http://192.168.1.5:5173")]
  #expect(decide("http://192.168.1.5:5173/src/main.tsx", mainFrame: true, origins: live) == .allow)
  #expect(decide("http://192.168.1.5:5173/", mainFrame: true) == .openExternally(url("http://192.168.1.5:5173/")))
}

@Test func topLevelNavigationAwayOpensOnlyAllowlistedSchemesExternally() {
  #expect(decide("https://example.com/page", mainFrame: true) == .openExternally(url("https://example.com/page")))
  #expect(decide("mailto:someone@example.com", mainFrame: true) == .openExternally(url("mailto:someone@example.com")))
  #expect(decide("poutine://open?id=x", mainFrame: true) == .openExternally(url("poutine://open?id=x")))
  for raw in ["tel:5551234", "sms:5551234", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "facetime://x", "https://user:pw@example.com/", "capacitor://evil/index.html", "blob:capacitor://localhost/abc"] {
    #expect(decide(raw, mainFrame: true) == .deny, "\(raw)")
  }
}

@Test func framesCannotLeaveTheAppOrigin() {
  for raw in ["https://example.com/", "http://192.168.1.20/", "data:text/html,<script>1</script>", "blob:https://evil.example/abc", "javascript:alert(1)", "poutine://open"] {
    #expect(decide(raw, mainFrame: false) == .deny, "\(raw)")
  }
}

@Test func theIndexSchemeAnswersOnlyTheAppOrigin() {
  // SEC-1: `poutine-index:` answers CORS only for the app origin; any other Origin is refused.
  #expect(WebViewNavigationPolicy.indexSchemeAllowedOrigin("capacitor://localhost", appOrigins: appOrigins) == "capacitor://localhost")
  #expect(WebViewNavigationPolicy.indexSchemeAllowedOrigin("https://evil.example", appOrigins: appOrigins) == nil)
  #expect(WebViewNavigationPolicy.indexSchemeAllowedOrigin("null", appOrigins: appOrigins) == nil)
  #expect(WebViewNavigationPolicy.indexSchemeAllowedOrigin(nil, appOrigins: appOrigins) == nil)
  #expect(WebViewNavigationPolicy.indexSchemeAllowedOrigin("capacitor://localhost.evil", appOrigins: appOrigins) == nil)
  let live = [url("capacitor://localhost"), url("http://192.168.1.5:5173")]
  #expect(WebViewNavigationPolicy.indexSchemeAllowedOrigin("http://192.168.1.5:5173", appOrigins: live) == "http://192.168.1.5:5173")
}
