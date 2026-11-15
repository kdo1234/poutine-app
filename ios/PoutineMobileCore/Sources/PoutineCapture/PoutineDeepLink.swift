import Foundation

/// One owner for turning a `poutine://` URL into the `{ path, query, url }`
/// payload the web layer takes (`WebLayerDeepLinkInbox`, `PoutineCapture.takeDeepLinks`)
/// (see src/platform/iosNativeBridge.ts and
/// src/domain/poutineNavigationLinks.ts on the TS side). AppDelegate,
/// SceneDelegate and CaptureAppIntegration each computed this inline before
/// (LINKS) — with a drift bug: `url.host.map { "/" + $0 }` alone dropped any
/// path segment after the host, so `poutine://object/task_123` became
/// `/object` instead of `/object/task_123`.
public enum PoutineDeepLink {
  public struct WebLayerPayload: Equatable, Sendable {
    public let path: String
    public let query: String
    public let url: String
  }

  /// The vault a `poutine://object/<id>?vault=<id>` link names (src/domain/objectReferenceLinks.ts
  /// objectReferenceTargetFromUrl), nil for a link that names none.
  public static func linkVaultId(for url: URL) -> String? {
    guard url.scheme == "poutine", url.host == "object" else { return nil }
    let vault = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
      .first { $0.name == "vault" }?.value?.trimmingCharacters(in: .whitespaces) ?? ""
    return vault.isEmpty ? nil : vault
  }

  public static func webLayerPayload(for url: URL) -> WebLayerPayload {
    let path = url.host.map { "/" + $0 + url.path } ?? url.path
    return WebLayerPayload(path: path, query: url.query ?? "", url: url.absoluteString)
  }

  /// How many links wait for a window or its page at most (Y14). Past it the oldest goes: a
  /// burst of links before a scene attaches or a page starts can't grow a queue without bound.
  public static let maxPendingLinks = 8

  /// Queues `link` for a window or page that can't take it yet, keeping the newest `maxPendingLinks`.
  public static func queuePending<Link>(_ link: Link, in pending: inout [Link]) {
    pending.append(link)
    if pending.count > maxPendingLinks { pending.removeFirst(pending.count - maxPendingLinks) }
  }
}
