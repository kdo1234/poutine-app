import Foundation

/// What the iOS WKWebView does with a navigation (SEC-1, SEC-2): the native
/// half of Electron's `electron/navigationGuard.ts`.
///
/// The WebView stays on the app origin (`capacitor://localhost`, or the dev
/// live-reload server). A top-level navigation or new window elsewhere never
/// loads in the WebView: a URL that passes the external-link allowlist (the
/// schemes `safeExternalUrl` in `src/domain/safeExternalUrl.ts` allows) opens
/// in the system, anything else is dropped. A frame (the PDF preview) may
/// only load the app origin, `about:` and app-made `blob:` URLs, so a frame
/// cannot navigate itself to a remote page. An app HTML page other than the
/// renderer entry is not a navigation target.
public enum WebViewNavigationDecision: Equatable, Sendable {
  /// Load it in the WebView (Capacitor's default handling).
  case allow
  /// Cancel it and hand the URL to the system (Safari, Mail, or this app's own `poutine:` handler).
  case openExternally(URL)
  /// Cancel it.
  case deny
}

public enum WebViewNavigationPolicy {
  /// The schemes a link may open in the system; mirrors `safeExternalUrl`.
  public static let externalSchemes: Set<String> = ["http", "https", "mailto", "poutine"]

  /// - Parameters:
  ///   - url: the navigation's target.
  ///   - isMainFrame: true for the top-level frame or a new window (`targetFrame == nil`).
  ///   - appOrigins: the app's own origins (Capacitor's `localURL` and `serverURL`).
  public static func decide(url: URL, isMainFrame: Bool, appOrigins: [URL]) -> WebViewNavigationDecision {
    if isAppOrigin(url, appOrigins: appOrigins) {
      if Self.isDisallowedAppHtml(url) { return .deny }
      return .allow
    }
    let scheme = url.scheme?.lowercased() ?? ""
    if isMainFrame {
      // about:blank is the WebView's own empty page; every other off-origin
      // top-level load leaves the app.
      if scheme == "about", url.absoluteString == "about:blank" { return .allow }
      return externalSchemes.contains(scheme) && hasTarget(url) ? .openExternally(url) : .deny
    }
    switch scheme {
    case "about":
      return .allow
    case "blob":
      // blob:<origin>/<uuid>: only blobs this app made (the attachment PDF preview).
      let inner = String(url.absoluteString.dropFirst("blob:".count))
      guard let innerURL = URL(string: inner) else { return .deny }
      return isAppOrigin(innerURL, appOrigins: appOrigins) ? .allow : .deny
    default:
      return .deny
    }
  }

  /// The `Access-Control-Allow-Origin` the `poutine-index:` scheme answers a request from
  /// `requestOrigin` with: that origin when it is one of the app's own, nil otherwise (the
  /// request is refused). Never `*` and never an origin echoed back unchecked (SEC-1).
  public static func indexSchemeAllowedOrigin(_ requestOrigin: String?, appOrigins: [URL]) -> String? {
    guard let requestOrigin, let parsed = URL(string: requestOrigin), let origin = origin(of: parsed) else { return nil }
    return appOrigins.contains { self.origin(of: $0) == origin } && origin == requestOrigin.lowercased() ? origin : nil
  }

  static func origin(of url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(), !host.isEmpty else { return nil }
    let port = url.port.map { ":\($0)" } ?? ""
    return "\(scheme)://\(host)\(port)"
  }

  /// App-origin HTML other than the renderer entry (the old host page) is refused.
  private static func isDisallowedAppHtml(_ url: URL) -> Bool {
    let name = url.lastPathComponent.lowercased()
    return name.hasSuffix(".html") && name != "index.html"
  }

  static func isAppOrigin(_ url: URL, appOrigins: [URL]) -> Bool {
    guard let target = origin(of: url) else { return false }
    return appOrigins.contains { origin(of: $0) == target }
  }

  private static func hasTarget(_ url: URL) -> Bool {
    switch url.scheme?.lowercased() {
    case "http", "https": return !(url.host ?? "").isEmpty && url.user == nil && url.password == nil
    default: return !url.absoluteString.isEmpty
    }
  }
}
