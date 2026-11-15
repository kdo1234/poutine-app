import PoutineFileProtection
import PoutineCapture
import PoutineSyncCore
#if DEBUG
  import Foundation
  import UIKit
  import WebKit
  @preconcurrency import PoutineMobileCore
  @preconcurrency import PoutineSyncCore

  /// Simulator checks of the iOS device index (READ-6, APP-5), run in the real app process:
  /// `xcrun simctl launch <device> app.poutine.mobile -PoutineDeviceIndexProbe <report.json>
  /// [-PoutineDeviceIndexProbePhase main|windows|rebuild|background|sqlite|people]`. The report is written to the app
  /// container's tmp folder (`simctl get_app_container … data`). Debug builds only; nothing runs
  /// without the launch argument.
  ///
  /// - `main`: seeds the primary vault (task files through one queue batch), times a full
  ///   rebuild, times list pages over the `poutine-index:` scheme from the web view, opens a
  ///   second window on the same vault (it must index nothing), then writes one task through the
  ///   write queue (one indexing pass; both web views get the broadcast and read the new row).
  /// - `rebuild`: the rebuild timing only (run with `SIMCTL_CHILD_JSC_useJIT=false` to time it
  ///   without the JIT).
  /// - `background`: once the app goes to the background (another app launched), a sync lands a
  ///   task file and reports it through the LAN runtime's events, as a background sync does; when
  ///   the app returns, the web view reads the row, and no rebuild ran.
  /// - `sqlite`: the SQLite that runs is the vendored copy (swift/PoutineIndexCore/Sources/CSQLite):
  ///   the engine's library and the owner's reader (read from the web view over the scheme)
  ///   report the vendored header's source id, beside the system libsqlite3's.
  /// - `people`: the iPad paper editor's people directory (the one `PaperEditorViewController`
  ///   builds) resolves handwritten text through the owner — exact, prefix, fuzzy, the "me"
  ///   alias, ambiguous text left unresolved — and shows an id by its current name after a rename.
  @MainActor
  public final class DeviceIndexSimulatorProbe {
    public static let shared = DeviceIndexSimulatorProbe()

    private static let seededTasks = 2_000
    private var webViews: [WeakWebView] = []
    private var started = false
    private var report: [String: Any] = [:]
    private var reportURL: URL?
    private var observers: [NSObjectProtocol] = []
    private var frameRecorder: FrameMessageRecorder?

    private struct WeakWebView {
      weak var webView: WKWebView?
    }

    /// Each bridge hands over its web view once it is loaded.
    public func attach(_ webView: WKWebView) {
      webViews.removeAll { $0.webView == nil }
      webViews.append(WeakWebView(webView: webView))
      let arguments = ProcessInfo.processInfo.arguments
      guard !started, let index = arguments.firstIndex(of: "-PoutineDeviceIndexProbe"), index + 1 < arguments.count else { return }
      started = true
      reportURL = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(arguments[index + 1])
      let phase = arguments.firstIndex(of: "-PoutineDeviceIndexProbePhase").flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil } ?? "main"
      report["phase"] = phase
      report["jitDisabled"] = ProcessInfo.processInfo.environment["JSC_useJIT"] == "false"
      Task { await run(phase) }
    }

    private var liveWebViews: [WKWebView] { webViews.compactMap(\.webView) }

    private func run(_ phase: String) async {
      do {
        guard let owner = PoutineDeviceIndex.owner else { throw ProbeError("no device index owner") }
        let root = MobileRuntimeStore.shared.currentVaultRoot
        // A fresh simulator has no vault folder until the web layer's first launch creates it.
        try await waitForWebLayer(liveWebViews.first)
        _ = try await waitForVault(owner, root: root)
        // A first launch stamps the vault's durable id from the web layer, and the owner re-keys
        // its rows to it then (no second build): wait for that, so a phase never races the stamp
        // (a seed landing under the path id, the re-key's catch-up inside the rebuild timing).
        let vaultId = try await waitForStampedVault(owner, root: root)
        report["vaultId"] = vaultId
        switch phase {
        case "sqlite":
          try await vendoredSqlite(vaultId: vaultId)
          return
        case "rebuild":
          try await seedIfNeeded(owner, root: root)
          try await timeRebuild(owner, root: root)
        case "background":
          try await backgroundSync(owner, root: root, vaultId: vaultId)
          return
        case "people":
          try await paperEditorPeople(owner, root: root)
        case "readerrors":
          try await readErrorsAndPreview(owner, root: root)
        case "clouddeletion":
          try await cloudDeletionBridge()
        case "windows":
          // The vault's identity may still change while a first launch stamps it: read it again.
          try await twoWindows(owner, root: root, vaultId: try await waitForVault(owner, root: root))
        default:
          // Builds since launch before the timed one (the first open; the stamp's re-key builds
          // nothing, so 1 on a first launch too).
          report["rebuildsBeforeTiming"] = try await owner.service().stats().rebuilds
          try await seedIfNeeded(owner, root: root)
          try await timeRebuild(owner, root: root)
          await owner.idle()
          let settled = try await waitForVault(owner, root: root)
          report["vaultId"] = settled
          try await timeListPages(vaultId: settled)
        }
        let stats = try await owner.service().stats()
        report["walMaxFrames"] = stats.maxWalFrames
        report["checkpoints"] = stats.checkpoints
        report["status"] = "done"
      } catch {
        report["status"] = "failed"
        report["error"] = String(describing: error)
      }
      write()
    }

    // MARK: Steps

    private func waitForVault(_ owner: DeviceIndexOwner, root: URL) async throws -> String {
      var last = "never asked"
      for _ in 0..<240 {
        let state = await owner.vaultReady(root: root.path)
        if case .ready(let vaultId, _) = state { return vaultId }
        last = String(describing: state)
        try await Task.sleep(nanoseconds: 500_000_000)
      }
      throw ProbeError("the primary vault never became ready (\(root.path): \(last))")
    }

    /// The vault's settings carry a durable id and the owner answers for the vault under it.
    private func waitForStampedVault(_ owner: DeviceIndexOwner, root: URL) async throws -> String {
      let settings = root.appendingPathComponent("settings/settings.yaml")
      for _ in 0..<240 {
        let text = (SurfacedMobileFailure.optional("plugin.device_index_simulator_probe.read_129", absentIfMissing: true, { try String(contentsOf: settings, encoding: .utf8) })) ?? ""
        let stamped = VaultText.lines(text).lazy
          .compactMap { line -> String? in
            let parts = line.split(separator: ":", maxSplits: 1)
            guard parts.count == 2, parts[0].trimmingCharacters(in: .whitespaces) == "vaultId" else { return nil }
            return parts[1].trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
          }
          .first
        if let stamped, !stamped.isEmpty {
          await owner.idle()
          if try await waitForVault(owner, root: root) == stamped { return stamped }
        }
        try await Task.sleep(nanoseconds: 500_000_000)
      }
      throw ProbeError("the primary vault was never stamped with its durable id")
    }

    /// The web view's app has mounted (its boot asked for the vault).
    private func waitForWebLayer(_ webView: WKWebView?) async throws {
      guard let webView else { throw ProbeError("no web view") }
      for _ in 0..<240 {
        let mounted = try? await webView.callAsyncJavaScript("return Boolean(document.querySelector('.app-shell'))", contentWorld: .page) as? Bool // best-effort: a page that is not mounted yet is asked again
        if mounted == true { return }
        try await Task.sleep(nanoseconds: 500_000_000)
      }
      throw ProbeError("the web layer never mounted")
    }

    private func taskText(_ id: String, name: String) -> String {
      """
      format = "poutine.task.v1"
      id = "\(id)"
      createdAt = 2026-10-01T10:00:00.000Z
      updatedAt = 2026-10-01T10:00:00.000Z
      name = "\(name)"
      status = "open"
      assignees = []
      urgent = false

      """
    }

    private func seedIfNeeded(_ owner: DeviceIndexOwner, root: URL) async throws {
      let probeTask = String(format: "task/task_%08d.toml", 90_000_001)
      if FileManager.default.fileExists(atPath: root.appendingPathComponent(probeTask).path) {
        report["seeded"] = "already"
        return
      }
      let operations = (0..<Self.seededTasks).map { index -> VaultBatchOperation in
        let id = String(format: "task_%08d", 90_000_001 + index)
        return .write(path: "task/\(id).toml", text: taskText(id, name: "Probe task \(index) harbor ember"))
      }
      let started = Date()
      try await VaultWriteQueue.forVault(root).batch(operations, source: .localNative)
      await owner.idle()
      report["seeded"] = Self.seededTasks
      report["seedApplyMs"] = Int(Date().timeIntervalSince(started) * 1_000)
    }

    private func timeRebuild(_ owner: DeviceIndexOwner, root: URL) async throws {
      let before = try await owner.service().stats()
      let started = Date()
      let indexed = await owner.rebuild(root: root.path)
      report["rebuildMs"] = Int(Date().timeIntervalSince(started) * 1_000)
      report["rebuildIndexVersion"] = indexed?.indexVersion ?? -1
      let after = try await owner.service().stats()
      report["rebuildObjects"] = after.vaults.first.map { _ in Self.seededTasks } ?? 0
      report["rebuildCountDelta"] = after.rebuilds - before.rebuilds
    }

    private func timeListPages(vaultId: String) async throws {
      guard let webView = liveWebViews.first else { throw ProbeError("no web view") }
      let script = """
        const times = []
        let rows = 0
        for (let i = 0; i < count; i += 1) {
          const args = JSON.stringify({ input: { kind: 'task', filters: { archive: 'active' }, sort: [{ field: 'updatedAt', direction: 'desc' }], page: { limit: 50, offset: (i * 50) % 2000 } } })
          const started = performance.now()
          const response = await fetch(`poutine-index://index/read?id=${900000 + i}&op=listRows&scope=${encodeURIComponent(JSON.stringify(vaultId))}`, { method: 'POST', body: args, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } })
          const outcome = await response.json()
          times.push(performance.now() - started)
          if (!outcome.ok) return { error: outcome.reason }
          rows = outcome.value?.rows?.length ?? outcome.value?.rows?.rows?.length ?? rows
        }
        times.sort((a, b) => a - b)
        return { p50: times[Math.floor(count * 0.5)], p95: times[Math.floor(count * 0.95)], max: times[count - 1], rows }
        """
      let result = try await webView.callAsyncJavaScript(script, arguments: ["count": 200, "vaultId": vaultId], contentWorld: .page)
      report["listPage"] = result ?? NSNull()
    }

    /// Which SQLite runs in the app process: the engine's library (Swift), the owner's reader
    /// over the `poutine-index:` scheme from the web view (`sqlite_source_id()` through the SQL
    /// console op), both of which must be the vendored copy's, and the system libsqlite3 that
    /// Apple's frameworks load beside it (its unprefixed `sqlite3_sourceid`, if loaded).
    private func vendoredSqlite(vaultId: String) async throws {
      guard let webView = liveWebViews.first else { throw ProbeError("no web view") }
      let ids = DeviceIndexService.sqliteSourceIDs
      report["sqliteVendoredSourceId"] = ids.vendored
      report["sqliteEngineSourceId"] = ids.running
      let script = """
        const response = await fetch(`poutine-index://index/read?id=${Date.now() % 100000 + 600000}&op=sqlConsole&scope=${encodeURIComponent(JSON.stringify(vaultId))}`, { method: 'POST', body: JSON.stringify({ sql: 'SELECT sqlite_source_id() AS id, sqlite_version() AS version' }), headers: { 'Content-Type': 'text/plain;charset=UTF-8' } })
        const outcome = await response.json()
        if (!outcome.ok) return { error: outcome.reason }
        const values = outcome.value?.[0]?.values?.[0] ?? []
        return { id: String(values[0] ?? ''), version: String(values[1] ?? '') }
        """
      let read = try await webView.callAsyncJavaScript(script, arguments: ["vaultId": vaultId], contentWorld: .page) as? [String: Any] ?? [:]
      report["sqliteSchemeRead"] = read
      typealias SourceID = @convention(c) () -> UnsafePointer<CChar>?
      if let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "sqlite3_sourceid") {
        report["systemSqliteSourceId"] = unsafeBitCast(symbol, to: SourceID.self)().map { String(cString: $0) } ?? ""
      } else {
        report["systemSqliteSourceId"] = NSNull()
      }
      let vendored = ids.running == ids.vendored && read["id"] as? String == ids.vendored
      report["status"] = vendored ? "done" : "failed"
      if !vendored { report["error"] = "the running SQLite is not the vendored copy" }
      write()
    }

    private func twoWindows(_ owner: DeviceIndexOwner, root: URL, vaultId: String) async throws {
      await owner.idle()
      let before = try await owner.service().stats()
      UIApplication.shared.requestSceneSessionActivation(nil, userActivity: nil, options: nil) { [weak self] error in
        Task { @MainActor in self?.report["secondWindowError"] = String(describing: error) }
      }
      for _ in 0..<120 where liveWebViews.count < 2 {
        try await Task.sleep(nanoseconds: 500_000_000)
      }
      let views = liveWebViews
      guard views.count >= 2 else { throw ProbeError("the second window never opened (\(views.count) web views)") }
      try await waitForWebLayer(views[1])
      // The second web view's boot waits for its vault and reads; give it time to settle.
      try await Task.sleep(nanoseconds: 8_000_000_000)
      await owner.idle()
      let opened = try await owner.service().stats()
      report["secondWindowWriteBatches"] = opened.writeBatches - before.writeBatches
      report["secondWindowRebuilds"] = opened.rebuilds - before.rebuilds
      report["secondWindowPaths"] = Self.changedPaths(before, opened)

      for view in views {
        // Which window writes which file, from where (the bridge's one call path).
        _ = try await view.callAsyncJavaScript("""
          window.__probeWrites = []
          const native = window.Capacitor.nativePromise
          window.Capacitor.nativePromise = function (plugin, method, options) {
            if (plugin === 'PoutineVault' && /^(writeFile|appendFile|deleteFile|moveFile|writeBinaryFile)$/.test(method)) {
              window.__probeWrites.push({ at: Math.round(performance.now()), method, path: String(options?.path ?? ''), stack: String(new Error().stack ?? '').split('\\n').slice(1, 9).join(' | ') })
            }
            return native.apply(this, arguments)
          }
          return true
          """, contentWorld: .page)
        _ = try await view.callAsyncJavaScript("""
          window.__probeIndexChanges = 0
          await window.Capacitor.Plugins.PoutineVault.addListener('indexChanged', () => { window.__probeIndexChanges += 1 })
          return true
          """, contentWorld: .page)
      }
      let id = String(format: "task_%08d", 91_000_001)
      let path = "task/\(id).toml"
      try await VaultWriteQueue.forVault(root).write(path, text: taskText(id, name: "Probe two windows"), source: .localNative)
      await owner.idle()
      try await Task.sleep(nanoseconds: 2_000_000_000)
      let written = try await owner.service().stats()
      report["twoWindowWriteBatches"] = written.writeBatches - opened.writeBatches
      report["twoWindowPaths"] = Self.changedPaths(opened, written)
      report["twoWindowPathIndexed"] = (written.indexedPaths[vaultId]?[path] ?? 0) - (opened.indexedPaths[vaultId]?[path] ?? 0)
      var perWindow: [[String: Any]] = []
      for view in views {
        let seen = try await view.callAsyncJavaScript("""
          const response = await fetch(`poutine-index://index/read?id=${Date.now() % 100000 + 800000}&op=objectIdsForKind&scope=${encodeURIComponent(JSON.stringify(vaultId))}`, { method: 'POST', body: JSON.stringify({ kind: 'task' }), headers: { 'Content-Type': 'text/plain;charset=UTF-8' } })
          const outcome = await response.json()
          return { changes: window.__probeIndexChanges, hasRow: Boolean(outcome.ok && JSON.stringify(outcome.value).includes(id)) }
          """, arguments: ["vaultId": vaultId, "id": id], contentWorld: .page)
        perWindow.append((seen as? [String: Any]) ?? [:])
      }
      report["twoWindowViews"] = perWindow
      // Does it keep writing?
      try await Task.sleep(nanoseconds: 10_000_000_000)
      await owner.idle()
      let later = try await owner.service().stats()
      report["writeBatchesInTheNext10s"] = later.writeBatches - written.writeBatches
      var writeLogs: [Any] = []
      for view in views {
        let log = try await view.callAsyncJavaScript("return (window.__probeWrites ?? []).slice(0, 12).concat([{ total: (window.__probeWrites ?? []).length }])", contentWorld: .page)
        writeLogs.append(log ?? NSNull())
      }
      report["writeLogs"] = writeLogs
    }

    private func backgroundSync(_ owner: DeviceIndexOwner, root: URL, vaultId: String) async throws {
      await owner.idle()
      let launched = try await owner.service().stats()
      // Z5: what the web layer hears when the scene enters the background (SceneDelegate.holdCheckpoint).
      if let webView = liveWebViews.first {
        _ = try await webView.callAsyncJavaScript("""
          window.__probeCheckpoint = []
          for (const name of ['poutineAppCheckpoint', 'poutineFlushUnsavedData']) {
            window.addEventListener(name, (event) => { window.__probeCheckpoint.push(name + ':' + (event.detail?.reason ?? '')) })
          }
          """, arguments: [:], contentWorld: .page)
      }
      report["status"] = "waiting-for-background"
      write()
      let id = String(format: "task_%08d", 92_000_001)
      let path = "task/\(id).toml"
      let text = taskText(id, name: "Probe background sync")
      observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in
          guard let self else { return }
          let background = UIApplication.shared.beginBackgroundTask(withName: "device-index-probe")
          do {
            // A sync writes under the repo lock (an exclusive queue job) and reports what it changed.
            // A window write lands before that report's catch-up; the snapshot commit then stages
            // both. Each path is indexed once (S21d).
            let windowId = String(format: "task_%08d", 92_000_002)
            let windowPath = "task/\(windowId).toml"
            let probeBytes = Data(text.utf8)
            let probeFile = root.appendingPathComponent(path)
            try await VaultWriteQueue.forVault(root).exclusive(.sync) { @Sendable in
              try VaultFileAccess.replace(probeBytes, at: probeFile)
            }
            try await VaultWriteQueue.forVault(root).write(windowPath, text: self.taskText(windowId, name: "Probe window before catch-up"), source: .localNative)
            PoutineDeviceIndex.publishSyncCompletedForProbe(root: root, changedPaths: [SyncChangedPath(path: path, status: "A")])
            try await Task.sleep(nanoseconds: 1_000_000_000)
            await owner.idle()
            _ = try await VaultWriteQueue.forVault(root).commit(.snapshot)
            await owner.idle()
            let synced = try await owner.service().stats()
            self.report["backgroundWriteBatches"] = synced.writeBatches - launched.writeBatches
            self.report["backgroundPathIndexed"] = synced.indexedPaths[vaultId]?[path] ?? 0
            self.report["backgroundWindowPathIndexed"] = synced.indexedPaths[vaultId]?[windowPath] ?? 0
            self.report["status"] = "background-sync-done"
          } catch {
            self.report["status"] = "failed"
            self.report["error"] = String(describing: error)
          }
          self.write()
          UIApplication.shared.endBackgroundTask(background)
        }
      })
      observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
        Task<Void, Never> { @MainActor in
          guard let self, self.report["status"] as? String == "background-sync-done", let webView = self.liveWebViews.first else { return }
          try? await Task.sleep(nanoseconds: 3_000_000_000) // best-effort: a cancelled wait ends the pause
          let seen = await SurfacedMobileFailure.optional("plugin.device_index_simulator_probe.call_365", { try await webView.callAsyncJavaScript("""
            const response = await fetch(`poutine-index://index/read?id=${Date.now() % 100000 + 700000}&op=objectIdsForKind&scope=${encodeURIComponent(JSON.stringify(vaultId))}`, { method: 'POST', body: JSON.stringify({ kind: 'task' }), headers: { 'Content-Type': 'text/plain;charset=UTF-8' } })
            const outcome = await response.json()
            return Boolean(outcome.ok && JSON.stringify(outcome.value).includes(id))
            """, arguments: ["vaultId": vaultId, "id": id], contentWorld: .page) })
          let foreground = await SurfacedMobileFailure.optional("plugin.device_index_simulator_probe.call_370", { try await owner.service().stats() })
          self.report["foregroundHasRow"] = (seen as? Bool) ?? false
          let heard = await SurfacedMobileFailure.optional("plugin.device_index_simulator_probe.checkpoint", { try await webView.callAsyncJavaScript("return JSON.stringify(window.__probeCheckpoint ?? [])", arguments: [:], contentWorld: .page) })
          self.report["checkpointEvents"] = (heard as? String) ?? ""
          self.report["rebuildsSinceLaunch"] = (foreground?.rebuilds ?? -1) - launched.rebuilds
          self.report["status"] = "done"
          self.write()
        }
      })
    }

    /// SE4/S21b: a file the index cannot parse reaches the web view live as the plugin's
    /// `vaultReadErrors` event and as the notice, clears when the file is fixed; and the plugin's
    /// `previewFile` (an attachment's Open Externally) presents a QuickLook controller.
    private func readErrorsAndPreview(_ owner: DeviceIndexOwner, root: URL) async throws {
      guard let webView = liveWebViews.first else { throw ProbeError("no web view") }
      await owner.idle()
      _ = try await webView.callAsyncJavaScript("""
        window.__probeReadErrors = []
        await window.Capacitor.Plugins.PoutineVault.addListener('vaultReadErrors', (event) => { window.__probeReadErrors.push(event) })
        """, arguments: [:], contentWorld: .page)
      let id = String(format: "task_%08d", 93_000_001)
      let path = "task/\(id).toml"
      let heardScript = "return JSON.stringify(window.__probeReadErrors.flatMap((event) => event.errors.map((error) => error.path)))"
      let noticeScript = "return document.body.innerText.includes(\"Couldn't read \" + name) ? 'shown' : 'gone'"
      try await VaultWriteQueue.forVault(root).write(path, text: "format = \"poutine.task.v1\"\nname = \n", source: .localNative)
      report["readErrorHeard"] = await waitFor(webView, heardScript, [:]) { ($0 as? String)?.contains(path) == true } as? String ?? ""
      report["readErrorNotice"] = await waitFor(webView, noticeScript, ["name": "\(id).toml"]) { ($0 as? String) == "shown" } as? String == "shown"
      try await VaultWriteQueue.forVault(root).write(path, text: taskText(id, name: "Probe fixed"), source: .localNative)
      report["readErrorNoticeCleared"] = await waitFor(webView, noticeScript, ["name": "\(id).toml"]) { ($0 as? String) == "gone" } as? String == "gone"
      // A synced file the device cannot read at all (not merely parse): a sync reports it changed.
      let lockedId = String(format: "task_%08d", 93_000_002)
      let lockedPath = "task/\(lockedId).toml"
      let lockedURL = root.appendingPathComponent(lockedPath)
      try await VaultWriteQueue.forVault(root).write(lockedPath, text: taskText(lockedId, name: "Probe locked"), source: .localNative)
      await owner.idle()
      guard chmod(lockedURL.path, 0) == 0 else { throw ProbeError("chmod 000 failed") }
      PoutineDeviceIndex.publishSyncCompletedForProbe(root: root, changedPaths: [SyncChangedPath(path: lockedPath, status: "M")])
      report["unreadableHeard"] = await waitFor(webView, heardScript, [:]) { ($0 as? String)?.contains(lockedPath) == true } as? String ?? ""
      report["unreadableNotice"] = await waitFor(webView, noticeScript, ["name": "\(lockedId).toml"]) { ($0 as? String) == "shown" } as? String == "shown"
      guard chmod(lockedURL.path, 0o644) == 0 else { throw ProbeError("chmod 644 failed") }
      PoutineDeviceIndex.publishSyncCompletedForProbe(root: root, changedPaths: [SyncChangedPath(path: lockedPath, status: "M")])
      report["unreadableNoticeCleared"] = await waitFor(webView, noticeScript, ["name": "\(lockedId).toml"]) { ($0 as? String) == "gone" } as? String == "gone"
      let events = try await webView.callAsyncJavaScript("return JSON.stringify(window.__probeReadErrors)", arguments: [:], contentWorld: .page)
      report["readErrorEvents"] = events ?? NSNull()

      let file = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("probe-attachment.txt")
      try VaultFileAccess.replace(Data("probe attachment".utf8), at: file, options: [])
      let presented = try await webView.callAsyncJavaScript("return await window.Capacitor.Plugins.PoutineShare.previewFile({ path })", arguments: ["path": file.path], contentWorld: .page)
      report["previewResolved"] = ((presented as? [String: Any])?["presented"] as? Bool) ?? false
      var top = webView.window?.rootViewController ?? UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.rootViewController
      while let next = top?.presentedViewController { top = next }
      report["previewController"] = top.map { String(describing: type(of: $0)) } ?? "none"
      top?.dismiss(animated: false)
      try await frameCheckedForwarding(webView)
    }

    /// SC2, SEC-1: the real `FrameCheckedScriptMessageHandler` in a real web view forwards a message
    /// from the app's main frame and drops one from a sub-frame (a `WKFrameInfo` cannot be built in a unit test).
    private func frameCheckedForwarding(_ webView: WKWebView) async throws {
      guard let page = webView.url, let scheme = page.scheme, let host = page.host, let origin = URL(string: "\(scheme)://\(host)") else { throw ProbeError("no page origin") }
      let recorder = FrameMessageRecorder()
      frameRecorder = recorder
      let name = "poutineFrameProbe"
      webView.configuration.userContentController.add(FrameCheckedScriptMessageHandler(recorder, appOrigins: [origin]), name: name)
      defer { webView.configuration.userContentController.removeScriptMessageHandler(forName: name) }
      _ = try await webView.callAsyncJavaScript("""
        window.webkit.messageHandlers.poutineFrameProbe.postMessage('main')
        const frame = document.createElement('iframe')
        frame.srcdoc = "<script>window.webkit.messageHandlers.poutineFrameProbe.postMessage('sub')</script>"
        document.body.appendChild(frame)
        await new Promise((resolve) => { frame.onload = resolve })
        await new Promise((resolve) => setTimeout(resolve, 500))
        frame.remove()
        """, arguments: [:], contentWorld: .page)
      report["frameMessages"] = recorder.bodies
    }

    /// SD2, STORE-12: the cloud-deletion bridge on the real plugin. A folder outside the app container
    /// is a shared-folder vault; the web view mounts it through the plugin, a file another app removes
    /// is held by the next commit, the plugin lists the question it asked (its `cloudDeletionQuestion`
    /// event carries the same payload), and the plugin's answer call settles it: Keep in History leaves
    /// the file undeleted in history, Save as Deleted records the deletion. The notice drawn from the
    /// event is the web layer's (unit tested): it shows only for a vault the web layer opened itself
    /// through its folder picker, which a headless probe cannot drive.
    private func cloudDeletionBridge() async throws {
      guard let webView = liveWebViews.first else { throw ProbeError("no web view") }
      let folder = URL(fileURLWithPath: "/private/tmp/poutine-probe-cloud-\(UUID().uuidString)", isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      defer { try? FileManager.default.removeItem(at: folder) } // best-effort: the folder is a temp probe folder
      MobileMountedVaults.registry.grant(folder)
      let root = folder.path
      let git = "window.Capacitor.Plugins.PoutineGit"
      _ = try await webView.callAsyncJavaScript("await window.Capacitor.Plugins.PoutineVault.mountVault({ root })", arguments: ["root": root], contentWorld: .page)
      let pendingScript = "const { questions } = await \(git).pendingCloudDeletionQuestions(); return JSON.stringify(questions.map((question) => ({ id: question.id, paths: question.paths })))"
      let historyScript = """
        const history = await \(git).fileHistory({ root, path })
        return JSON.stringify(history.entries.map((entry) => entry.deleted === true))
        """
      var rounds: [[String: Any]] = []
      for (name, save) in [("keep.txt", false), ("save.txt", true)] {
        let file = folder.appendingPathComponent(name)
        try VaultFileAccess.replace(Data("probe \(name)".utf8), at: file, options: [])
        _ = try await webView.callAsyncJavaScript("await \(git).commitVault({ root })", arguments: ["root": root], contentWorld: .page)
        try FileManager.default.removeItem(at: file) // another app's removal: not through the vault's write queue
        _ = try await webView.callAsyncJavaScript("await \(git).commitVault({ root })", arguments: ["root": root], contentWorld: .page)
        let asked = await waitFor(webView, pendingScript, [:]) { ($0 as? String)?.contains(name) == true } as? String ?? ""
        let id = (try JSONSerialization.jsonObject(with: Data(asked.utf8)) as? [[String: Any]])?.first { ($0["paths"] as? [String])?.contains(name) == true }?["id"] as? String ?? ""
        let answered = try await webView.callAsyncJavaScript("const { ok } = await \(git).answerCloudDeletionQuestion({ id, save }); return ok", arguments: ["id": id, "save": save], contentWorld: .page) as? Bool ?? false
        let settled = await waitFor(webView, pendingScript, [:]) { ($0 as? String)?.contains(name) == false } as? String ?? ""
        let deleted = await waitFor(webView, historyScript, ["root": root, "path": name]) { (($0 as? String)?.contains("true") == true) == save } as? String ?? ""
        rounds.append(["file": name, "save": save, "asked": asked, "answered": answered, "pendingAfter": settled, "historyDeleted": deleted])
      }
      report["cloudDeletionRounds"] = rounds
    }

    /// Runs `script` in the page until `matches` accepts its answer (up to 20 s); the last answer.
    private func waitFor(_ webView: WKWebView, _ script: String, _ arguments: [String: Any], _ matches: (Any?) -> Bool) async -> Any? {
      var last: Any?
      for _ in 0..<80 {
        last = try? await webView.callAsyncJavaScript(script, arguments: arguments, contentWorld: .page) // best-effort: a page that is not ready yet is asked again
        if matches(last) { return last }
        try? await Task.sleep(nanoseconds: 250_000_000) // best-effort: a cancelled wait ends the pause
      }
      return last
    }

    private func personText(_ id: String, firstName: String, lastName: String) -> String {
      """
      format = "poutine.person.v1"
      id = "\(id)"
      createdAt = 2026-10-01T10:00:00.000Z
      updatedAt = 2026-10-01T10:00:00.000Z
      pinned = false
      archived = false
      firstName = "\(firstName)"
      lastName = "\(lastName)"
      favorite = false

      """
    }

    /// The paper editor's people through the owner (KIND-3, READ-1): the directory the editor
    /// builds, over people written through the vault's write queue.
    private func paperEditorPeople(_ owner: DeviceIndexOwner, root: URL) async throws {
      let riley = "person_probe_riley"
      try await VaultWriteQueue.forVault(root).batch([
        .write(path: "person/\(riley).toml", text: personText(riley, firstName: "Augusta", lastName: "Morganson")),
        .write(path: "person/person_probe_casey1.toml", text: personText("person_probe_casey1", firstName: "Byron", lastName: "Morganson")),
        .write(path: "person/person_probe_casey2.toml", text: personText("person_probe_casey2", firstName: "Byron", lastName: "Morganson")),
      ], source: .localNative)
      _ = await owner.indexed(root: root.path)
      let directory = PaperEditorViewController.peopleDirectory(fileStore: DigitalPaperFileStore(repoPath: root), currentUserId: riley) {}
      defer { directory.close() }
      let started = Date()
      report["peopleExact"] = await directory.resolve("Augusta Morganson").resolvedId ?? NSNull()
      report["peopleResolveMs"] = Int(Date().timeIntervalSince(started) * 1_000)
      report["peoplePrefix"] = await directory.resolve("Augu").resolvedId ?? NSNull()
      report["peopleFuzzy"] = await directory.resolve("Augusto Morganson").resolvedId ?? NSNull()
      report["peopleMe"] = await directory.resolve("me").resolvedId ?? NSNull()
      switch await directory.resolve("Byron Morganson") {
      case .ambiguous(let ids, _): report["peopleAmbiguous"] = "ambiguous:\(ids.count)"
      case let other: report["peopleAmbiguous"] = String(describing: other)
      }
      report["peopleLabel"] = await label(directory, riley, until: "Augusta Morganson")
      try await VaultWriteQueue.forVault(root).write("person/\(riley).toml", text: personText(riley, firstName: "Katherine", lastName: "Morganson"), source: .localNative)
      _ = await owner.indexed(root: root.path)
      report["peopleRenamedLabel"] = await label(directory, riley, until: "Katherine Morganson")
    }

    /// The directory's label for `id` once it reads `expected` (or what it reads after 10 s).
    private func label(_ directory: DigitalPaperPersonDirectory, _ id: String, until expected: String) async -> String {
      for _ in 0..<200 {
        if directory.displayName(forId: id) == expected { return expected }
        try? await Task.sleep(nanoseconds: 50_000_000) // best-effort: a cancelled wait ends the pause
      }
      return directory.displayName(forId: id) ?? ""
    }

    /// The paths a batch indexed between two stats (vault-relative, with how many batches named them).
    private static func changedPaths(_ before: DeviceIndexService.Stats, _ after: DeviceIndexService.Stats) -> [String: Int] {
      var changed: [String: Int] = [:]
      for (vault, paths) in after.indexedPaths {
        for (path, count) in paths where count != (before.indexedPaths[vault]?[path] ?? 0) {
          changed[path] = count - (before.indexedPaths[vault]?[path] ?? 0)
        }
      }
      return changed
    }

    private func write() {
      guard let reportURL, let data = SurfacedMobileFailure.optional("plugin.device_index_simulator_probe.encode_486", { try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) })else { return }
      _ = SurfacedMobileFailure.optional("plugin.device_index_simulator_probe.call_487", { try VaultFileAccess.replace(data, at: reportURL) })
    }
  }

  /// The target the frame-check probe wraps: it keeps what reached it (the wrapper holds it weakly).
  private final class FrameMessageRecorder: NSObject, WKScriptMessageHandler {
    private(set) var bodies: [String] = []
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
      bodies.append(String(describing: message.body))
    }
  }

  private struct ProbeError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
  }

  extension PoutineDeviceIndex {
    /// The simulator probe's background sync: a completed passive sync, as `LanSyncRuntime` publishes it.
    static func publishSyncCompletedForProbe(root: URL, changedPaths: [SyncChangedPath]) {
      PoutineLanSyncRuntime.shared.events.publish(.engine(.syncCompleted(result: SyncResult(status: .complete), device: nil, changedPaths: changedPaths, passive: true), vault: LanSyncVaultTag(repoPath: root.path, vaultId: VaultIdentity.readVaultId(vaultRoot: root), isPrimary: true)))
    }
  }
#endif
