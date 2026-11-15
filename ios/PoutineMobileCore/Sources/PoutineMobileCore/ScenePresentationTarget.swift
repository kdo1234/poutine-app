import Foundation

/// One attached window scene as the presentation rule sees it.
public struct ScenePresentationCandidate<ID: Hashable>: Equatable {
  public let id: ID
  public let isForegroundActive: Bool
  public let hasKeyWindow: Bool
  /// Grows each time a scene becomes active; the largest is the one the user used last.
  public let lastActivation: Int
  /// The vault this window's page has open (`PoutineCapture.setOpenVault`), nil before it says.
  public let vaultId: String?

  public init(id: ID, isForegroundActive: Bool, hasKeyWindow: Bool, lastActivation: Int, vaultId: String? = nil) {
    self.id = id
    self.isForegroundActive = isForegroundActive
    self.hasKeyWindow = hasKeyWindow
    self.lastActivation = lastActivation
    self.vaultId = vaultId
  }
}

/// Which iPad window (scene) a native presentation or deep link goes to: the quick-capture
/// composer, the "Start recording?" confirmation, a `poutine://` link handed to the web layer.
///
/// 1. The scene that received it (a link opened in that window), when still attached.
/// 2. Else the foreground-active scene with the key window (the one the user is typing in).
/// 3. Else the most recently activated foreground-active scene.
/// 4. Else the most recently activated attached scene (an intent that launched the app in
///    the background presents in the window it will open into).
/// nil only when no scene is attached; the caller then keeps it pending for the next scene.
///
/// A link naming a vault (`?vault=<id>`) first narrows the choice to the windows showing that
/// vault, by the same rules; with none, every window is a candidate (the page then refuses it
/// with "This link is for <vault>").
public enum ScenePresentationTarget {
  public static func choose<ID: Hashable>(_ candidates: [ScenePresentationCandidate<ID>], received: ID? = nil, vault: String? = nil) -> ID? {
    if let vault {
      let showing = candidates.filter { $0.vaultId == vault }
      if !showing.isEmpty { return choose(showing, received: received) }
    }
    if let received, candidates.contains(where: { $0.id == received }) { return received }
    let active = candidates.filter(\.isForegroundActive)
    if let key = active.filter(\.hasKeyWindow).max(by: { $0.lastActivation < $1.lastActivation }) { return key.id }
    if let recent = active.max(by: { $0.lastActivation < $1.lastActivation }) { return recent.id }
    return candidates.max(by: { $0.lastActivation < $1.lastActivation })?.id
  }

  /// The scene a hardware key command goes to: the foreground-active scene holding the app's
  /// key window (`hasKeyWindow` must be `UIWindow.isKeyWindow`, never "the scene has a key
  /// window": in Split View both scenes are foreground-active and each has a key window of its
  /// own). nil when no window is key: the command goes nowhere rather than to a guessed window.
  public static func keyInput<ID: Hashable>(_ candidates: [ScenePresentationCandidate<ID>]) -> ID? {
    candidates.first { $0.isForegroundActive && $0.hasKeyWindow }?.id
  }

  /// This web view has no window scene of its own. Not a substitute scene: with two scenes
  /// and a nil window, the first connected scene is the other window, and the web layer
  /// would cache that as this view's window id.
  public static let unknownWindowSceneId = "ios_scene_unknown"

  /// The persistent identifier of this view's own window scene. A view with no window scene
  /// is `unknownWindowSceneId`; another attached scene is never used in its place.
  public static func windowSceneId(own persistentIdentifier: String?) -> String {
    persistentIdentifier ?? unknownWindowSceneId
  }
}
