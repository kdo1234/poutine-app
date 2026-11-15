import Foundation
import Synchronization

/// The `poutine://` links waiting for one window's web layer (APP-5: one inbox per process,
/// one queue per web view). A cold launch from a link (a widget, Shortcuts, the Watch) delivers
/// it before the window's page has loaded, let alone registered a listener, so pushing it into
/// the web view lost it. Links are queued here instead, and the page takes them
/// (`PoutineCapture.takeDeepLinks`) when its bridge starts and whenever native signals that one
/// arrived; a page that reloads takes what is still queued.
public final class WebLayerDeepLinkInbox: Sendable {
  public static let shared = WebLayerDeepLinkInbox()

  private struct State: Sendable {
    var queues: [String: [PoutineDeepLink.WebLayerPayload]] = [:]
    /// The vault each web view's page has open (`PoutineCapture.setOpenVault`), so a link naming
    /// a vault goes to a window showing it (`ScenePresentationTarget.choose(vault:)`).
    var openVaults: [String: String] = [:]
  }

  private let state = Mutex(State())

  public init() {}

  /// Queue `link` for the web view `webView` (its `poutine-index:` client id).
  public func queue(_ link: PoutineDeepLink.WebLayerPayload, for webView: String) {
    state.withLock { s in PoutineDeepLink.queuePending(link, in: &s.queues[webView, default: []]) }
  }

  /// Every link queued for `webView`, oldest first; the queue is empty afterwards.
  public func take(for webView: String) -> [PoutineDeepLink.WebLayerPayload] {
    state.withLock { $0.queues.removeValue(forKey: webView) ?? [] }
  }

  /// The page in `webView` has `vaultId` open; an empty id: none.
  public func setOpenVault(_ vaultId: String, for webView: String) {
    state.withLock { $0.openVaults[webView] = vaultId.isEmpty ? nil : vaultId }
  }

  /// The vault the page in `webView` has open, nil before it says (or with none open).
  public func openVault(for webView: String) -> String? {
    state.withLock { $0.openVaults[webView] }
  }

  /// `webView` went away: what it never took goes with it.
  public func drop(_ webView: String) {
    state.withLock { s in
      _ = s.queues.removeValue(forKey: webView)
      _ = s.openVaults.removeValue(forKey: webView)
    }
  }
}
