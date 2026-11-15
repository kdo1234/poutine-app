import Foundation
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore

/// Tells an open paper editor that a write it did not make touched its page's files: a vault
/// write-queue change of its vault (another window's editor, a native writer) or a LAN sync's
/// changed paths. The editor then merges the disk into its canvas (`DigitalPaperInkReconcile`).
/// Its own saves are recognized by the editor's base (the files still hash to it).
final class DigitalPaperExternalInkWrites: Sendable {
  private let queueObserver: UUID?
  private let syncSubscription: NativeEventFanout<LanSyncRuntimeEvent>.Subscription?

  init(root: URL, paths: [String], onChange: @escaping @MainActor () -> Void) {
    let watched = Set(paths)
    let notify: @Sendable () -> Void = { Task { @MainActor in onChange() } }
    queueObserver = VaultWriteQueue.addChangeObserver { event in
      if DigitalPaperInkFileWatch.touches(root: root, paths: watched, changedRoot: event.root, changedPaths: event.changes.map(\.relativePath)) { notify() }
    }
    syncSubscription = PoutineLanSyncRuntime.shared.events.subscribe { event in
      guard let (changedRoot, changes) = PoutineDeviceIndex.syncReport(event) else { return }
      // A sync that could not say what it changed may have changed the page.
      if changes == nil || DigitalPaperInkFileWatch.touches(root: root, paths: watched, changedRoot: changedRoot, changedPaths: changes?.map(\.path) ?? []) { notify() }
    }
  }

  deinit {
    if let queueObserver { VaultWriteQueue.removeChangeObserver(queueObserver) }
    if let syncSubscription { PoutineLanSyncRuntime.shared.events.unsubscribe(syncSubscription) }
  }
}

/// This window's hold on editing one page (`DigitalPaperEditorSessions`), released when the
/// editor goes.
final class DigitalPaperEditorSessionClaim: Sendable {
  private let key: String
  private let token: UUID

  /// nil while another window edits the page.
  init?(root: URL, paperId: String) {
    let key = DigitalPaperEditorSessions.key(root: root, paperId: paperId)
    guard let token = DigitalPaperEditorSessions.shared.claim(key) else { return nil }
    self.key = key
    self.token = token
  }

  deinit { DigitalPaperEditorSessions.shared.release(key, token: token) }
}
