import Foundation
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineMobileCore
@preconcurrency import PoutineSyncCore

/// The per-process owners behind several iPad windows (scenes), each with its own Capacitor
/// bridge: one LAN runtime whose events reach every bridge, background results that are
/// published instead of dropped, BG task registration exactly once, and the rule that picks
/// the window a deep link or composer goes to.
@Suite struct LanSyncRuntimeSuite {
  /// SYNC-CLASS-2: the command-path payloads carry the native markers: a pairing advertise
  /// failure's `advertiseFailure`, a heads-only completion's `headsOnly`; others carry neither.
  @Test func commandPathPayloadsCarryAdvertiseFailureAndHeadsOnly() {
    let failed = LanSyncRuntimeEvent.transportErrorData(message: "Show pairing code failed: keys.", errorClass: .pairing, advertiseFailure: true)
    #expect(failed["errorClass"] as? String == "pairing" && failed["advertiseFailure"] as? Bool == true)
    let other = LanSyncRuntimeEvent.transportErrorData(message: "Re-arm failed.", errorClass: .transient, advertiseFailure: false)
    #expect(other["advertiseFailure"] == nil)
    let bridge = LanSyncClientID()
    let vault = LanSyncVaultTag(repoPath: "/vaults/primary", vaultId: "vault-primary", isPrimary: true)
    let pushed = LanSyncCompletion(deviceId: "mac", deviceName: "Mac", result: SyncResult(status: .complete, headsOnly: true),
                                   changedPaths: [], vault: vault, initiator: bridge).eventData(for: bridge)
    #expect(pushed["headsOnly"] as? Bool == true && pushed["passive"] == nil)
    let synced = LanSyncCompletion(deviceId: "mac", deviceName: "Mac", result: SyncResult(status: .complete),
                                   changedPaths: [], vault: vault, initiator: nil).eventData(for: bridge)
    #expect(synced["headsOnly"] == nil && synced["passive"] as? Bool == true)
  }

  /// FU-PAIRING-CATCH (L2296): a failed advertise rejects with the error's own message and
  /// publishes a pairing-class transport error marked `advertiseFailure`, so the renderer ends
  /// the pairing session.
  @Test func failedAdvertiseReportsMarkedPairingErrorAndRejectsWithMessage() {
    struct KeysMissing: LocalizedError { var errorDescription: String? { "keys missing" } }
    let failure = PairingAdvertiseFailure(error: KeysMissing())
    #expect(failure.rejectMessage == "keys missing")
    guard case let .transportError(message, errorClass, advertiseFailure) = failure.event else {
      Issue.record("expected a transportError event"); return
    }
    #expect(message == "Show pairing code failed: keys missing")
    #expect(errorClass == .pairing && advertiseFailure)
    let plain = PairingAdvertiseFailure(error: CocoaError(.fileNoSuchFile))
    #expect(plain.rejectMessage == CocoaError(.fileNoSuchFile).localizedDescription)
  }

  // MARK: Fan-out

  @Test func everySubscriberGetsEveryEventUntilItUnsubscribes() {
    let fanout = NativeEventFanout<Int>()
    let first = Recorder<Int>()
    let second = Recorder<Int>()
    let a = fanout.subscribe { first.append($0) }
    fanout.subscribe { second.append($0) }
    fanout.publish(1)
    fanout.unsubscribe(a)
    fanout.publish(2)
    #expect(first.values == [1])
    #expect(second.values == [1, 2])
    #expect(fanout.subscriberCount == 1)
  }

  // MARK: Background task registration

  @Test func backgroundTasksRegisterOncePerProcess() {
    let registered = Recorder<String>()
    let registration = LanSyncBackgroundTaskRegistration { identifier in
      registered.append(identifier)
      return true
    }
    #expect(registration.registerOnce() == LanSyncBackgroundTaskRegistration.identifiers)
    // A second scene's bridge loading (or a second launch path) registers nothing.
    #expect(registration.registerOnce().isEmpty)
    #expect(registered.values == ["app.poutine.lan-sync.refresh", "app.poutine.lan-sync.app-refresh"])
    #expect(registration.isRegistered)
  }

  // MARK: One engine per process

  @Test func twoBridgesShareOneEngineAndBothGetItsEvents() async throws {
    let h = Harness()
    let bridgeA = h.subscribe()
    let bridgeB = h.subscribe()
    async let first = h.runtime.ensureStarted(claimedBy: UUID())
    async let second = h.runtime.ensureStarted(claimedBy: UUID())
    let (engineA, engineB) = try await (first, second)
    #expect(engineA === engineB)
    #expect(h.factory.primaryBuilds == 1)
    #expect(engineA.startCount == 1)

    engineA.emit(.headsChanged(deviceId: "mac"))
    for bridge in [bridgeA, bridgeB] {
      #expect(bridge.values.contains { event in
        if case .engine(.headsChanged(deviceId: "mac"), let vault) = event { return vault == LanSyncVaultTag(repoPath: "/vaults/primary", vaultId: "vault-primary", isPrimary: true) }
        return false
      })
    }
  }

  @Test func aSyncResultReachesEveryBridgeTaggedWithItsInitiatorAndVault() async throws {
    let h = Harness()
    let bridgeA = h.subscribe()
    let bridgeB = h.subscribe()
    let clientA = UUID()
    h.factory.nextChangedPaths = [SyncChangedPath(path: "tasks/t1.md", status: "M")]
    try await h.runtime.addRepo("/vaults/b", claimedBy: clientA)
    let completion = try await h.runtime.sync(with: Harness.mac, canonicalRepoPath: "/vaults/b", initiator: clientA)
    #expect(completion.vault == LanSyncVaultTag(repoPath: "/vaults/b", vaultId: "vault-b"))
    for bridge in [bridgeA, bridgeB] {
      let completions = bridge.completions
      #expect(completions.count == 1)
      #expect(completions.first?.initiator == clientA)
      #expect(completions.first?.vault.repoPath == "/vaults/b")
      #expect(completions.first?.changedPaths == [SyncChangedPath(path: "tasks/t1.md", status: "M")])
    }
  }

  @Test func aJoinChoiceReachesTheEngineOnlyWhenTheUserMadeIt() async throws {
    let h = Harness()
    _ = try await h.runtime.sync(with: Harness.mac, canonicalRepoPath: nil, initiator: nil)
    #expect(h.runtime.allEngines.allSatisfy { $0.joinConsents.isEmpty })
    _ = try await h.runtime.sync(with: Harness.mac, canonicalRepoPath: nil, initiator: nil, joinVault: true)
    #expect(h.runtime.allEngines.flatMap { $0.joinConsents } == [Harness.mac.id])
  }

  @Test func backgroundCatchUpPublishesWhatItChanged() async throws {
    let h = Harness()
    let bridge = h.subscribe()
    h.factory.reachable = ["mac"]
    h.factory.nextChangedPaths = [SyncChangedPath(path: "notes/n1.md", status: "A")]
    let report = try await h.runtime.runBackgroundCatchUp(trigger: "silent-push", discoveryWait: 0, perPeerTimeout: 5)
    #expect(report.pairedCount == 1)
    #expect(report.completions.map(\.changedPaths) == [[SyncChangedPath(path: "notes/n1.md", status: "A")]])
    #expect(report.completions.first?.initiator == nil)
    #expect(bridge.completions.first?.changedPaths?.first?.path == "notes/n1.md")
    #expect(bridge.values.contains { event in
      if case .backgroundCatchUpFinished(let finished) = event { return finished.trigger == "silent-push" }
      return false
    })
  }

  /// A peer's sync that runs past its time limit (cancellation is best effort: a merge in
  /// progress finishes) still changed the vault: what it changed is published when it ends,
  /// so the index and every window catch up. The sync stays in flight until this test
  /// releases it, and the limit is 0, so the limit always lands first. The report is that
  /// outcome; the bridge event is the late publish. There is no clock.
  @Test(.timeLimit(.minutes(1))) func aSyncThatOutlivesItsTimeLimitStillPublishesWhatItChanged() async throws {
    let h = Harness()
    let bridge = h.subscribe()
    h.factory.reachable = ["mac"]
    h.factory.nextChangedPaths = [SyncChangedPath(path: "notes/late.md", status: "M")]
    h.factory.syncHoldsUntilReleased = true
    let report = try await h.runtime.runBackgroundCatchUp(trigger: "silent-push", discoveryWait: 0, perPeerTimeout: 0)
    #expect(report.unfinishedDeviceIds == ["mac"])
    #expect(report.completions.isEmpty)
    h.factory.releaseHeldSyncs()
    let late = await bridge.nextCompletion()
    #expect(late?.changedPaths == [SyncChangedPath(path: "notes/late.md", status: "M")], "the late sync's changes were dropped")
    #expect(late?.deviceId == "mac")
  }

  /// The silent-push budget and a BG task's expiry cancel the catch-up: that must reach the
  /// peer sync in flight, not leave it running detached until its own time limit.
  /// Every wait here is on an event, never a clock: the cancel goes out only once the sync has
  /// started (a cancel before that finds no sync in flight and proves nothing), and the sync's
  /// end says whether the cancellation reached it or its 30 s delay ran out. The time limit
  /// only turns a hang (the catch-up waiting out its 60 s per-peer limit) into a failure.
  @Test(.timeLimit(.minutes(1))) func cancellingTheCatchUpCancelsTheSyncInFlight() async throws {
    let h = Harness()
    h.factory.reachable = ["mac"]
    h.factory.syncDelay = 30
    h.factory.syncHonorsCancellation = true
    var syncEvents = h.factory.syncEvents.makeAsyncIterator()
    let catchUp = Task { try await h.runtime.runBackgroundCatchUp(trigger: "silent-push", discoveryWait: 0, perPeerTimeout: 60) }
    #expect(await syncEvents.next() == .started)
    catchUp.cancel()
    let report = try await catchUp.value
    #expect(report.unfinishedDeviceIds == ["mac"])
    #expect(await syncEvents.next() == .ended(cancelled: true), "the in-flight sync never saw the cancellation")
  }

  @Test func theTransportStopsOnlyWhenNoBridgeClaimsIt() async throws {
    let h = Harness()
    let (a, b) = (UUID(), UUID())
    let engine = try await h.runtime.ensureStarted(claimedBy: a)
    _ = try await h.runtime.ensureStarted(claimedBy: b)
    #expect(h.runtime.stopTransport(claimedBy: a) == false)
    #expect(engine.stopped == false)
    #expect(h.runtime.stopTransport(claimedBy: b))
    #expect(engine.stopped)
    #expect(h.runtime.isStarted == false)
  }

  @Test func aStopWhileStartingLeavesTheTransportStopped() async throws {
    let h = Harness()
    let client = UUID()
    h.factory.holdStarts = true
    let start = Task { try await h.runtime.ensureStarted(claimedBy: client) }
    try await waitForLanEvent("the primary engine never appeared") { !h.runtime.allEngines.isEmpty }
    #expect(h.runtime.stopTransport(claimedBy: client))
    h.factory.holdStarts = false
    await #expect(throws: CancellationError.self) { try await start.value }
    #expect(h.runtime.isStarted == false)
    #expect(h.runtime.primaryEngine == nil)
  }

  @Test func aMountedVaultStopsWhenTheLastBridgeThatAddedItLetsGo() async throws {
    let h = Harness()
    let (a, b) = (UUID(), UUID())
    _ = try await h.runtime.ensureStarted(claimedBy: a)
    try await h.runtime.addRepo("/vaults/b", claimedBy: a)
    try await h.runtime.addRepo("/vaults/b", claimedBy: b)
    #expect(h.factory.mountedBuilds == 1)
    let repoEngine = try #require(h.factory.mounted["/vaults/b"])
    #expect(h.runtime.removeRepo("/vaults/b", claimedBy: a) == false)
    #expect(repoEngine.stopped == false)
    h.runtime.release(client: b) // b's window closed
    #expect(repoEngine.stopped)
    #expect(h.runtime.mountedRepoPaths.isEmpty)
  }

  @Test func mountedEnginesReportEventsTaggedButNotDiscovery() async throws {
    let h = Harness()
    let bridge = h.subscribe()
    _ = try await h.runtime.ensureStarted(claimedBy: nil)
    try await h.runtime.addRepo("/vaults/b", claimedBy: UUID())
    let repoEngine = try #require(h.factory.mounted["/vaults/b"])
    repoEngine.emit(.deviceLost(deviceId: "mac"))
    repoEngine.emit(.headsChanged(deviceId: "mac"))
    let engineEvents = bridge.values.compactMap { event -> (LanSyncEngineEvent, LanSyncVaultTag)? in
      if case .engine(let engineEvent, let vault) = event, !vault.isPrimary { return (engineEvent, vault) }
      return nil
    }
    #expect(engineEvents.count == 1)
    #expect(engineEvents.first?.1.vaultId == "vault-b")
  }

  // MARK: Switching the primary vault

  /// Finding: switching vaults left LAN sync on the old vault, and untagged primary results
  /// were applied to whatever vault was primary when they arrived.
  @Test func switchingThePrimaryVaultRestartsLanSyncOnTheNewVaultAndTagsEveryResult() async throws {
    let h = Harness()
    let bridge = h.subscribe()
    let client = UUID()
    let old = try await h.runtime.ensureStarted(claimedBy: client)
    let before = try await h.runtime.sync(with: Harness.mac, canonicalRepoPath: nil, initiator: client)
    #expect(before.vault == LanSyncVaultTag(repoPath: "/vaults/primary", vaultId: "vault-primary", isPrimary: true))

    h.factory.primaryPath = "/vaults/other"
    await h.runtime.primaryVaultChanged()
    #expect(old.stopped)
    #expect(h.factory.primaryBuilds == 2)
    #expect(h.factory.primaryPaths == ["/vaults/primary", "/vaults/other"])
    let new = try #require(h.runtime.primaryEngine)
    #expect(new !== old)
    // A late event of the old engine names the old vault, never the new primary.
    old.emit(.headsChanged(deviceId: "mac"))
    new.emit(.headsChanged(deviceId: "ipad"))
    let tags = bridge.values.compactMap { event -> (String, String)? in
      if case .engine(.headsChanged(let deviceId), let vault) = event { return (deviceId, vault.repoPath) }
      return nil
    }
    #expect(tags.map(\.0) == ["mac", "ipad"])
    #expect(tags.map(\.1) == ["/vaults/primary", "/vaults/other"])
    let after = try await h.runtime.sync(with: Harness.mac, canonicalRepoPath: nil, initiator: client)
    #expect(after.vault.repoPath == "/vaults/other")
    // The transport claim survives the switch: one stop still stops it.
    #expect(h.runtime.stopTransport(claimedBy: client))
    #expect(new.stopped)
  }

  @Test func aSwitchWhileThePrimaryStartsDiscardsTheOldStart() async throws {
    let h = Harness()
    h.factory.holdStarts = true
    let start = Task { try await h.runtime.ensureStarted(claimedBy: UUID()) }
    try await waitForLanEvent("the first primary build never started") { h.factory.primaryBuilds > 0 }
    h.factory.primaryPath = "/vaults/other"
    let switched = Task { await h.runtime.primaryVaultChanged() }
    // The second build is the switch's engine; the old start is already discarded.
    try await waitForLanEvent("the replacement engine was never built") { h.factory.primaryBuilds >= 2 }
    h.factory.holdStarts = false
    await switched.value
    await #expect(throws: CancellationError.self) { try await start.value }
    let primary = try #require(h.runtime.primaryEngine)
    #expect(h.factory.primaryPaths.last == "/vaults/other")
    #expect(h.runtime.allEngines.filter { !$0.stopped }.count == 1)
    #expect(primary.stopped == false)
  }

  @Test func aStoppedTransportStaysStoppedAcrossASwitch() async throws {
    let h = Harness()
    h.factory.primaryPath = "/vaults/other"
    await h.runtime.primaryVaultChanged()
    #expect(h.factory.primaryBuilds == 0)
    #expect(h.runtime.isStarted == false)
  }

  /// A vault mounted beside the old primary that becomes the primary syncs through the primary
  /// engine only (one engine, one advert per vault).
  @Test func aMountedVaultThatBecomesThePrimaryKeepsOneEngine() async throws {
    let h = Harness()
    let client = UUID()
    _ = try await h.runtime.ensureStarted(claimedBy: client)
    try await h.runtime.addRepo("/vaults/b", claimedBy: client)
    let mounted = try #require(h.factory.mounted["/vaults/b"])
    h.factory.primaryPath = "/vaults/b"
    await h.runtime.primaryVaultChanged()
    #expect(mounted.stopped)
    #expect(h.runtime.mountedRepoPaths.isEmpty)
    let primary = try #require(h.runtime.primaryEngine)
    #expect(try await h.runtime.ensureRepoEngine("/vaults/b") === primary)
  }

  /// Finding: every vault shares the protocol repoId, so the vault id is the only gate; an
  /// unstamped mounted vault would sync (or adopt) whatever vault a peer offers.
  @Test func aMountedVaultSyncsOnlyUnderItsOwnStampedVaultId() throws {
    #expect(try LanSyncVaultScope.mountedEngineVaultId("vault_home", root: "/vaults/home") == "vault_home")
    #expect(throws: LanSyncVaultScope.UnstampedMountedVault(root: "/vaults/new")) {
      try LanSyncVaultScope.mountedEngineVaultId(nil, root: "/vaults/new")
    }
    #expect(throws: LanSyncVaultScope.UnstampedMountedVault(root: "/vaults/new")) {
      try LanSyncVaultScope.mountedEngineVaultId("", root: "/vaults/new")
    }
  }

  // MARK: Mounted vault start races

  /// Finding 8: a mounted vault's engine that finished starting after the vault was removed (or
  /// the transport stopped) is stopped, never kept running with no bridge claiming it.
  @Test func aMountedEngineWhoseVaultWasRemovedWhileItStartedIsStopped() async throws {
    let h = Harness()
    let client = UUID()
    _ = try await h.runtime.ensureStarted(claimedBy: client)
    h.factory.holdStarts = true
    let add = Task { try await h.runtime.addRepo("/vaults/b", claimedBy: client) }
    try await waitForLanEvent("the mounted engine never appeared") { h.factory.mounted["/vaults/b"] != nil }
    #expect(h.runtime.removeRepo("/vaults/b", claimedBy: client))
    h.factory.holdStarts = false
    await #expect(throws: CancellationError.self) { try await add.value }
    let engine = try #require(h.factory.mounted["/vaults/b"])
    #expect(engine.stopped)
    #expect(h.runtime.allEngines.count == 1)
    #expect(h.runtime.mountedRepoPaths.isEmpty)
  }

  @Test func forgettingAMountedVaultStopsItsEngineAndRemovesItsDeviceLocalVaultId() async throws {
    let h = Harness()
    let client = UUID()
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("forget-\(UUID().uuidString)")
    let record = root.appendingPathComponent(".poutine/sync/vault-id.yaml")
    try FileManager.default.createDirectory(at: record.deletingLastPathComponent(), withIntermediateDirectories: true)
    try "vaultId: vault_home\n".write(to: record, atomically: true, encoding: .utf8)
    defer { try? FileManager.default.removeItem(at: root) }
    _ = try await h.runtime.ensureStarted(claimedBy: client)
    try await h.runtime.addRepo(root.path, claimedBy: client)
    try h.runtime.forgetRepo(root.path, claimedBy: client)
    #expect(h.runtime.mountedRepoPaths.isEmpty)
    #expect(!FileManager.default.fileExists(atPath: record.path))
  }

  @Test func aMountedEngineThatStartedAfterTheTransportStoppedIsStopped() async throws {
    let h = Harness()
    let client = UUID()
    _ = try await h.runtime.ensureStarted(claimedBy: client)
    h.factory.holdStarts = true
    let add = Task { try await h.runtime.addRepo("/vaults/b", claimedBy: client) }
    try await waitForLanEvent("the mounted engine never appeared") { h.factory.mounted["/vaults/b"] != nil }
    #expect(h.runtime.stopTransport(claimedBy: client))
    h.factory.holdStarts = false
    await #expect(throws: CancellationError.self) { try await add.value }
    #expect(try #require(h.factory.mounted["/vaults/b"]).stopped)
    #expect(h.runtime.allEngines.isEmpty)
  }

  // MARK: Automatic sync, once per process

  @Test func theAutoSyncSwitchReachesEveryEngineNowAndLater() async throws {
    let h = Harness(persistedAutoSync: false)
    let primary = try await h.runtime.ensureStarted(claimedBy: UUID())
    // Built before any web view said: the persisted switch.
    #expect(primary.autoSync == false)
    // Any window flips it; the one shared engine follows (no per-window scheduler).
    h.runtime.setAutoSyncEnabled(true)
    #expect(primary.autoSync == true)
    #expect(h.runtime.isAutoSyncEnabled)
    try await h.runtime.addRepo("/vaults/b", claimedBy: UUID())
    let mounted = try #require(h.factory.mounted["/vaults/b"])
    #expect(mounted.autoSync == true)
    h.runtime.setAutoSyncEnabled(false)
    #expect(primary.autoSync == false)
    #expect(mounted.autoSync == false)
  }

  /// PV5: a revoke or forget rotated the tag key, so every vault's advertisement is published
  /// under it now (each mounted vault advertises its own instance).
  @Test func aTagKeyRotationRepublishesEveryEnginesAdvertisement() async throws {
    let h = Harness(persistedAutoSync: false)
    let primary = try await h.runtime.ensureStarted(claimedBy: UUID())
    try await h.runtime.addRepo("/vaults/b", claimedBy: UUID())
    let mounted = try #require(h.factory.mounted["/vaults/b"])
    h.runtime.refreshAdvertisements()
    #expect(primary.advertisementRefreshes == 1)
    #expect(mounted.advertisementRefreshes == 1)
  }

  /// The settle loop's sleep is the event. The in-flight sync ends on the first poll, and a
  /// sync that stays in flight is given up when the budget is spent. No wall clock.
  @Test func leavingTheForegroundWaitsForAutoSyncsInFlight() async throws {
    let probe = SettleProbe()
    let h = Harness(sleep: { seconds in await probe.onWait(seconds) })
    let primary = try await h.runtime.ensureStarted(claimedBy: UUID())
    probe.track(primary)
    primary.inFlight = true
    #expect(await h.runtime.waitForAutoSyncToSettle(settle: 0, timeout: 5, pollInterval: 0.01))
    #expect(primary.inFlight == false)
    probe.keepInFlight()
    primary.inFlight = true
    #expect(await h.runtime.waitForAutoSyncToSettle(settle: 0.02, timeout: 0.1, pollInterval: 0.01) == false)
    #expect(primary.inFlight == true)
  }

  @Test func pendingPeersAreWokenAtMostOncePerInterval() {
    let wake = LanPendingPeerWake(minimumInterval: 300)
    let start = Date(timeIntervalSince1970: 1_000)
    #expect(wake.pendingChanged(["mac", "ipad"], reachable: ["ipad"], now: start) == ["mac"])
    // The next commit leaves the same peer behind a minute later: no second round yet.
    #expect(wake.pendingChanged(["mac"], reachable: [], now: start.addingTimeInterval(60)).isEmpty)
    #expect(wake.due(reachable: [], now: start.addingTimeInterval(301)) == ["mac"])
    #expect(wake.pendingChanged([], reachable: [], now: start.addingTimeInterval(900)).isEmpty)
  }

  @Test func thePersistedSwitchIsOnUnlessStoredOff() {
    #expect(LanAutoSyncSetting.isEnabled(appSettingsData: nil))
    #expect(LanAutoSyncSetting.isEnabled(appSettingsData: Data("{}".utf8)))
    #expect(LanAutoSyncSetting.isEnabled(appSettingsData: Data("not json".utf8)))
    #expect(LanAutoSyncSetting.isEnabled(appSettingsData: Data("{\"autoLanSyncEnabled\":true}".utf8)))
    #expect(LanAutoSyncSetting.isEnabled(appSettingsData: Data("{\"autoLanSyncEnabled\":false}".utf8)) == false)
  }

  @Test func oncePerProcessRunsItsBodyOnce() {
    let once = OncePerProcess()
    let runs = Recorder<Int>()
    #expect(once.run { runs.append(1) })
    // A second bridge's load (a second window) or a second launch path runs nothing.
    #expect(once.run { runs.append(2) } == false)
    #expect(runs.values == [1])
    #expect(once.hasRun)
  }

  // MARK: Window choice

  @Test func aLinkGoesToTheWindowThatReceivedItElseTheKeyActiveWindow() {
    let background = ScenePresentationCandidate(id: "a", isForegroundActive: false, hasKeyWindow: false, lastActivation: 3)
    let activeKey = ScenePresentationCandidate(id: "b", isForegroundActive: true, hasKeyWindow: true, lastActivation: 1)
    let activeOther = ScenePresentationCandidate(id: "c", isForegroundActive: true, hasKeyWindow: false, lastActivation: 2)
    let all = [background, activeKey, activeOther]
    #expect(ScenePresentationTarget.choose(all, received: "a") == "a")
    #expect(ScenePresentationTarget.choose(all, received: "gone") == "b")
    #expect(ScenePresentationTarget.choose([background, activeOther]) == "c")
    #expect(ScenePresentationTarget.choose([background]) == "a")
    #expect(ScenePresentationTarget.choose([ScenePresentationCandidate<String>]()) == nil)
  }

  /// A link naming a vault opens in a window showing that vault, even over the window that
  /// received it or the key window (which would refuse it: "This link is for <vault>").
  @Test func aLinkNamingAVaultGoesToAWindowShowingThatVault() {
    let receivedA = ScenePresentationCandidate(id: "a", isForegroundActive: true, hasKeyWindow: true, lastActivation: 3, vaultId: "vault_a")
    let olderB = ScenePresentationCandidate(id: "b", isForegroundActive: false, hasKeyWindow: false, lastActivation: 1, vaultId: "vault_b")
    let activeB = ScenePresentationCandidate(id: "c", isForegroundActive: true, hasKeyWindow: false, lastActivation: 2, vaultId: "vault_b")
    let all = [receivedA, olderB, activeB]
    #expect(ScenePresentationTarget.choose(all, received: "a", vault: "vault_b") == "c")
    #expect(ScenePresentationTarget.choose([receivedA, olderB], received: "a", vault: "vault_b") == "b")
    #expect(ScenePresentationTarget.choose(all, received: "b", vault: "vault_b") == "b")
    // No window shows it (or the link names none): the usual rule.
    #expect(ScenePresentationTarget.choose(all, received: "a", vault: "vault_z") == "a")
    #expect(ScenePresentationTarget.choose(all, received: "a", vault: nil) == "a")
  }

  /// Finding: in Split View both windows are foreground-active and each has a key window of
  /// its own; the first one listed got every key command. Only the app's key window does.
  @Test func aKeyCommandGoesToTheWindowHoldingTheAppsKeyWindowOnly() {
    let left = ScenePresentationCandidate(id: "left", isForegroundActive: true, hasKeyWindow: false, lastActivation: 5)
    let right = ScenePresentationCandidate(id: "right", isForegroundActive: true, hasKeyWindow: true, lastActivation: 1)
    let background = ScenePresentationCandidate(id: "bg", isForegroundActive: false, hasKeyWindow: true, lastActivation: 9)
    #expect(ScenePresentationTarget.keyInput([left, right]) == "right")
    #expect(ScenePresentationTarget.keyInput([background, left]) == nil)
    #expect(ScenePresentationTarget.keyInput([ScenePresentationCandidate<String>]()) == nil)
  }

  /// A web view with no window scene is unknown. Another attached scene is not this view:
  /// with two scenes and a nil window, the first connected scene is the other one.
  @Test func aWebViewWithNoWindowSceneDoesNotBorrowAnotherScene() {
    #expect(ScenePresentationTarget.windowSceneId(own: nil) == ScenePresentationTarget.unknownWindowSceneId)
    #expect(ScenePresentationTarget.windowSceneId(own: "scene-a") == "scene-a")
    #expect(ScenePresentationTarget.unknownWindowSceneId == "ios_scene_unknown")
  }

  /// A start-race poll that never sees its event fails at the deadline. It used to sleep 1 ms
  /// with no limit, so a missed event only slowed the run.
  @Test func aMissedStartEventFailsAtItsDeadline() async {
    await #expect(throws: MissedLanSyncEvent.self) {
      try await waitForLanEvent(timeout: .milliseconds(20), "the engine never appeared") { false }
    }
  }

  /// The fake engine slept 20 ms, then polled `holdStarts` with no limit. A hold the test
  /// never releases fails at the deadline instead.
  @Test func aHeldEngineStartFailsWhenTheReleaseNeverComes() async {
    let h = Harness()
    h.factory.holdStarts = true
    h.factory.startReleaseDeadline = .milliseconds(40)
    await #expect(throws: MissedLanSyncEvent.self) {
      try await h.runtime.ensureStarted(claimedBy: UUID())
    }
  }
}

// MARK: - Fakes

private final class Recorder<Value: Sendable>: Sendable {
  let events: AsyncStream<Value>
  private let continuation: AsyncStream<Value>.Continuation

  private struct State {
    var stored: [Value] = []
  }
  private let state = Mutex(State())
  init() { (events, continuation) = AsyncStream.makeStream() }

  func append(_ value: Value) {
    state.withLock { s in s.stored.append(value) }
    continuation.yield(value)
  }

  var values: [Value] { state.withLock { s in return s.stored } }

  deinit { continuation.finish() }
}

extension Recorder where Value == LanSyncRuntimeEvent {
  var completions: [LanSyncCompletion] {
    values.compactMap { event in
      if case .syncCompleted(let completion) = event { return completion }
      return nil
    }
  }

  /// The next published sync completion, including one already buffered.
  func nextCompletion() async -> LanSyncCompletion? {
    for await event in events {
      if case .syncCompleted(let completion) = event { return completion }
    }
    return nil
  }
}

private final class FakeEngine: LanSyncRuntimeEngine, Sendable {
  private let onEvent: @Sendable (LanSyncEngineEvent) -> Void
  private let factory: FakeFactory

  private struct State {
    var starts = 0
    var isStopped = false
    var autoSyncValue: Bool?
    var inFlightValue = false
    var refreshes = 0
    var joinConsents: [String] = []
  }
  private let state = Mutex(State())
  init(factory: FakeFactory, onEvent: @escaping @Sendable (LanSyncEngineEvent) -> Void) {
    self.factory = factory
    self.onEvent = onEvent
  }

  var startCount: Int { state.withLock { s in return s.starts } }
  var stopped: Bool { state.withLock { s in return s.isStopped } }
  var autoSync: Bool? { state.withLock { s in return s.autoSyncValue } }
  var joinConsents: [String] { state.withLock { s in s.joinConsents } }
  var advertisementRefreshes: Int { state.withLock { s in s.refreshes } }
  var inFlight: Bool {
    get { state.withLock { s in return s.inFlightValue } }
    set { state.withLock { s in s.inFlightValue = newValue } }
  }
  func emit(_ event: LanSyncEngineEvent) { onEvent(event) }

  func ensureStarted() async throws {
    // A second bridge joins this start only while it is still running. Twenty milliseconds
    // is that overlap window's deadline. A hold the test never releases fails at
    // `startReleaseDeadline` instead of polling with no limit.
    let overlapDeadline = ContinuousClock.now + .milliseconds(20)
    try await waitForLanEvent(timeout: factory.startReleaseDeadline, "the held engine start was never released") {
      !self.factory.holdStarts && ContinuousClock.now >= overlapDeadline
    }
    state.withLock { s in s.starts += 1 }
  }
  func allowVaultJoin(deviceId: String) { state.withLock { s in s.joinConsents.append(deviceId) } }
  func restart() async throws {}
  func startDiscovery() async throws {}
  func stop() { state.withLock { s in s.isStopped = true } }
  func reachablePeerIds() -> Set<String> { factory.reachable }
  func setLocalDeviceName(_ name: String) {}
  func setLocalWakeInfo(_ info: DeviceWakeInfo?) {}
  func refreshAdvertisement() { state.withLock { s in s.refreshes += 1 } }
  func setAutoSyncEnabled(_ enabled: Bool) { state.withLock { s in s.autoSyncValue = enabled } }
  var isBackgroundSyncInFlight: Bool { inFlight }
  func sync(with device: PairedDevice) async throws -> (result: SyncResult, changedPaths: [SyncChangedPath]?) {
    // A sync past the point where it can stop (a merge in progress) ignores cancellation and
    // finishes only when the test releases it. Any other delayed sync stops when cancelled.
    if factory.syncHoldsUntilReleased {
      await factory.holdSyncUntilReleased()
    } else {
      factory.note(.started)
      if let delay = factory.syncDelay, factory.syncHonorsCancellation {
        do {
          try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
        } catch {
          factory.note(.ended(cancelled: true))
          throw error
        }
      }
    }
    factory.note(.ended(cancelled: false))
    return (SyncResult(status: .complete), factory.nextChangedPaths)
  }
}

private enum FakeSyncEvent: Equatable, Sendable {
  case started
  case ended(cancelled: Bool)
}

private final class FakeFactory: Sendable {

  /// Each sync takes this long (nil: returns at once).
  private struct State {
    var primaryCount = 0
    var mountedEngines: [String: FakeEngine] = [:]
    var mountedCount = 0
    var reachableIds: Set<String> = []
    var changed: [SyncChangedPath]? = []
    var hold = false
    var delay: TimeInterval?
    var honorsCancellation = false
    var holdUntilReleased = false
    var heldSyncsReleased = false
    var heldSyncs: [CheckedContinuation<Void, Never>] = []
    var releaseDeadline: Duration = .seconds(120)
    var primaryRoot = "/vaults/primary"
    var builtPrimaryPaths: [String] = []
  }
  private let state = Mutex(State())
  var syncDelay: TimeInterval? {
    get { state.withLock { s in return s.delay } }
    set { state.withLock { s in s.delay = newValue } }
  }
  /// A delayed sync stops when cancelled (else it runs to the end regardless).
  var syncHonorsCancellation: Bool {
    get { state.withLock { s in return s.honorsCancellation } }
    set { state.withLock { s in s.honorsCancellation = newValue } }
  }
  /// The sync ignores cancellation and stays in flight until `releaseHeldSyncs`.
  var syncHoldsUntilReleased: Bool {
    get { state.withLock { s in return s.holdUntilReleased } }
    set { state.withLock { s in s.holdUntilReleased = newValue } }
  }
  /// Every sync's start and end, in order, so a test waits on the event instead of a clock.
  let syncEvents: AsyncStream<FakeSyncEvent>
  private let syncEvent: AsyncStream<FakeSyncEvent>.Continuation
  init() { (syncEvents, syncEvent) = AsyncStream.makeStream() }
  func note(_ event: FakeSyncEvent) { syncEvent.yield(event) }

  /// Park until `releaseHeldSyncs`. The start event is raised only once this sync is parked
  /// (or the release already happened), so a waiter cannot observe it early.
  func holdSyncUntilReleased() async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let alreadyReleased = state.withLock { s -> Bool in
        let alreadyReleased = s.heldSyncsReleased
        if !alreadyReleased { s.heldSyncs.append(continuation) }
        return alreadyReleased
      }
      note(.started)
      if alreadyReleased { continuation.resume() }
    }
  }

  func releaseHeldSyncs() {
    let pending = state.withLock { s -> [CheckedContinuation<Void, Never>] in
      s.heldSyncsReleased = true
      let pending = s.heldSyncs
      s.heldSyncs.removeAll()
      return pending
    }
    pending.forEach { $0.resume() }
  }

  /// While true, every engine's start waits (a start still in flight).
  var holdStarts: Bool {
    get { state.withLock { s in return s.hold } }
    set { state.withLock { s in s.hold = newValue } }
  }

  /// How long a held start waits to be released before that start fails.
  var startReleaseDeadline: Duration {
    get { state.withLock { s in return s.releaseDeadline } }
    set { state.withLock { s in s.releaseDeadline = newValue } }
  }

  var primaryBuilds: Int { state.withLock { s in return s.primaryCount } }
  var mountedBuilds: Int { state.withLock { s in return s.mountedCount } }
  var mounted: [String: FakeEngine] { state.withLock { s in return s.mountedEngines } }
  var reachable: Set<String> {
    get { state.withLock { s in return s.reachableIds } }
    set { state.withLock { s in s.reachableIds = newValue } }
  }
  var nextChangedPaths: [SyncChangedPath]? {
    get { state.withLock { s in return s.changed } }
    set { state.withLock { s in s.changed = newValue } }
  }

  /// The primary vault's root as the app store reports it now.
  var primaryPath: String {
    get { state.withLock { s in return s.primaryRoot } }
    set { state.withLock { s in s.primaryRoot = newValue } }
  }
  /// The vault each primary engine was built for, in order.
  var primaryPaths: [String] { state.withLock { s in return s.builtPrimaryPaths } }

  func makePrimary(_ path: String, _ onEvent: @escaping @Sendable (LanSyncEngineEvent) -> Void) -> FakeEngine {
    state.withLock { s in s.primaryCount += 1; s.builtPrimaryPaths.append(path) }
    return FakeEngine(factory: self, onEvent: onEvent)
  }

  func makeMounted(_ path: String, _ onEvent: @escaping @Sendable (LanSyncEngineEvent) -> Void) -> FakeEngine {
    let engine = FakeEngine(factory: self, onEvent: onEvent)
    state.withLock { s in s.mountedCount += 1; s.mountedEngines[path] = engine }
    return engine
  }
}

/// The runtime's settle sleep. The first positive wait ends the in-flight sync unless the
/// test is holding it, so the budget runs out instead of a clock.
private final class SettleProbe: Sendable {

  private struct State {
    var engine: FakeEngine?
    var holdInFlight = false
  }
  private let state = Mutex(State())
  func track(_ engine: FakeEngine) {
    state.withLock { s in s.engine = engine }
  }

  func keepInFlight() {
    state.withLock { s in s.holdInFlight = true }
  }

  func onWait(_ seconds: TimeInterval) async {
    guard seconds > 0 else { return }
    let (engine, hold) = current()
    if !hold { engine?.inFlight = false }
  }

  private func current() -> (FakeEngine?, Bool) {
    state.withLock { s in
    return (s.engine, s.holdInFlight)
    }
  }
}

/// A start-race wait that never saw its event. The deadline turns that into a failure.
private struct MissedLanSyncEvent: Error, CustomStringConvertible {
  let description: String
}

/// Poll until `ready`. Past `timeout` the missed event fails the caller instead of waiting with no limit.
private func waitForLanEvent(
  timeout: Duration = .seconds(30),
  _ missed: String,
  _ ready: @Sendable () -> Bool
) async throws {
  let deadline = ContinuousClock.now + timeout
  while !ready() {
    if ContinuousClock.now >= deadline {
      throw MissedLanSyncEvent(description: missed)
    }
    try await Task.sleep(nanoseconds: 1_000_000)
  }
}

private struct Harness {
  static let mac = PairedDevice(id: "mac", name: "Studio Mac")
  let factory = FakeFactory()
  let runtime: LanSyncRuntime<FakeEngine>

  init(persistedAutoSync: Bool = true, sleep settleSleep: (@Sendable (TimeInterval) async -> Void)? = nil) {
    let factory = factory
    let sleep: @Sendable (TimeInterval) async -> Void = settleSleep ?? { _ in }
    runtime = LanSyncRuntime(environment: LanSyncRuntimeEnvironment(
      primaryRepoPath: { factory.primaryPath },
      makePrimaryEngine: { path, onEvent in factory.makePrimary(path, onEvent) },
      makeMountedEngine: { path, onEvent in factory.makeMounted(path, onEvent) },
      vaultTag: { path in LanSyncVaultTag(repoPath: path, vaultId: "vault-\(URL(fileURLWithPath: path).lastPathComponent)") },
      activePairedDevices: { [Harness.mac] },
      persistedAutoSyncEnabled: { persistedAutoSync },
      sleep: sleep
    ))
  }

  func subscribe() -> Recorder<LanSyncRuntimeEvent> {
    let recorder = Recorder<LanSyncRuntimeEvent>()
    runtime.events.subscribe { recorder.append($0) }
    return recorder
  }
}
