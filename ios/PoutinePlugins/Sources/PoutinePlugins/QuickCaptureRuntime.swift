import AVFoundation
import Foundation
import os
import Synchronization
import PoutineCapture
@preconcurrency import PoutineMobileCore
import PoutineSpeechAnalyzer
import PoutineSpeechCore
import PoutineSyncCore
import Speech
import UIKit
#if canImport(ActivityKit)
import ActivityKit
#endif

/// Transcribes outbox recordings (Quick Capture and Watch audio on this iPhone).
struct SpeechAnalyzerCaptureTranscriber: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String {
    let locale = Locale.current
    let state = await SpeechAnalyzerSupport.assetState(for: locale)
    let recognizer = SFSpeechRecognizer(locale: locale)
    let surface = speechDownloadSurface()
    let selection = SpeechEngineSelectionInput(
      analyzerAvailable: SpeechAnalyzerSupport.isAvailable,
      analyzerLocaleSupported: await SpeechAnalyzerSupport.supportedLocale(for: locale) != nil,
      sfSpeechAvailable: recognizer?.isAvailable == true,
      sfSpeechSupportsOnDevice: recognizer?.supportsOnDeviceRecognition == true,
      requireOnDevice: true,
      localeIdentifier: locale.identifier,
      analyzerAssetReadiness: state.readiness,
      downloadSurface: surface,
      recordingKept: true
    )
    let kept = speechSystemDownloadMessage(surface: surface, recordingKept: true)
    do {
      return try await transcribeCaptureAudioFile(
        at: audioURL,
        selection: selection,
        analyzer: { url in try await SpeechAnalyzerSupport.transcribeFile(at: url, locale: locale, surface: surface, recordingKept: true) },
        sfSpeech: { url in try await SFSpeechFileTranscription.transcribe(url: url, locale: locale, requireOnDevice: true) }
      )
    } catch let error as SpeechFileTranscriptionRefusal where error.message == kept {
      throw CaptureOutboxError.speechModelMissing(error.message)
    } catch let error as SpeechAnalyzerLiveStartError {
      if case .assetsNotReady(let reason) = error { throw CaptureOutboxError.speechModelMissing(reason) }
      throw error
    }
  }
}

public struct QuickCaptureRecordingSnapshot: Sendable {
  public var state: String
  public var id: String?
  public var elapsed: TimeInterval
  public var level: Double
  public var message: String?

  static let idle = QuickCaptureRecordingSnapshot(state: "idle", id: nil, elapsed: 0, level: 0, message: nil)
}

public enum QuickCaptureRuntimeEvent: Sendable {
  case recording(QuickCaptureRecordingSnapshot)
  case capturesChanged
}

/// The app-process side of quick capture (Q1): the shared outbox, the
/// recorder, the processor and its triggers (launch, foreground, unlock,
/// extensions' Darwin pings, every new capture). Used by the PoutineCapture
/// plugin, the App Intents (Action button, Controls, Siri) and the native
/// composer.
public final class QuickCaptureRuntime: Sendable {
  public static let shared = QuickCaptureRuntime()

  public let outbox: CaptureOutbox
  public let settings: CaptureSettingsStore
  /// The process's one writer of the capture context the extensions read (APP-5).
  private let context: CaptureContextOwner
  private let processor: CaptureProcessor
  private struct State {
    var projectRefresh: Task<Void, Never>?
    var queueObserver: UUID?
    var recorder: QuickCaptureRecorder?
    var recordingMessage: String?
    var listeners: [UUID: @Sendable (QuickCaptureRuntimeEvent) -> Void] = [:]
    var started = false
    var protectedDataAvailable = true
    var lastLevelEmit = Date.distantPast
    var lifecycleObservers: [NSObjectProtocol] = []
  }
  private let state = OSAllocatedUnfairLock(uncheckedState: State())
  private let recordingStarts = SingleFlightStart<String>()
  /// The quick capture's claim on the process's one microphone (`AudioSessionOwner`).
  private static let microphoneClaimant = UUID()
  private static let logger = PoutineNativeLogger(category: "quick-capture")

  private init() {
    let appGroup = QuickCaptureRules.appGroupId
    let outbox = CaptureOutbox.shared(appGroupId: appGroup)
    let settings = CaptureSettingsStore.shared(appGroupId: appGroup)
    self.outbox = outbox
    self.settings = settings
    self.context = CaptureContextOwner(settings: settings)
    let protectedData = ProtectedDataFlag()
    self.protectedData = protectedData
    self.processor = CaptureProcessor(
      outbox: outbox,
      transcriber: SpeechAnalyzerCaptureTranscriber(),
      availability: { await QuickCaptureRuntime.resolveVaultAvailability(settings: settings) },
      isProtectedDataAvailable: { protectedData.value },
      publisher: QuickCaptureRuntime.vaultPublisher,
      resolvePeople: { names, root in
        // "@me" resolves to the current user of the vault the capture is saved to.
        let currentUserId = settings.context.vaults.first { $0.root == root }?.currentUserId ?? ""
        return await QuickCaptureRuntime.resolveCapturePeople(names, root: root, currentUserId: currentUserId)
      }
    )
  }

  /// A saved capture ends like an in-app save: committed through the vault commit the web
  /// layer's saves use (one commit per capture); the device index took its files from the
  /// write queue (READ-6); the commit then syncs with L1.
  static let vaultPublisher = CaptureVaultCommitPublisher(
    commit: { root in try await MobileVaultCommits.commitLocalChanges(root: root.path) },
    resolveRoot: { savedRoot in
      CaptureVaultRootLocator.currentRoot(
        savedRoot: savedRoot,
        documentsDirectory: FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      )
    }
  )

  private let protectedData: ProtectedDataFlag

  // MARK: Lifecycle

  /// Call once at launch (AppDelegate). Recovers recordings a kill
  /// interrupted and processes the outbox.
  @MainActor
  public func start() {
    let shouldStart = state.withLockUnchecked { s in
      defer { s.started = true }
      return !s.started
    }
    guard shouldStart else { return }
    protectedData.value = UIApplication.shared.isProtectedDataAvailable
    // Not the recordings this process is still writing (a Watch voice capture being stored
    // while the app launches, CaptureActiveRecordings): only the ones a kill interrupted.
    CaptureActiveRecordings.shared.recoverInterrupted(in: outbox)
    outbox.pruneSaved()
    let center = NotificationCenter.default
    let lifecycleObservers = [
      center.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { [weak self] _ in
        self?.protectedData.value = true
        self?.processSoon()
      },
      center.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main) { [weak self] _ in
        self?.protectedData.value = false
      },
      center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.processSoon()
        self?.refreshProjectsSoon()
      },
    ]
    state.withLockUnchecked { $0.lifecycleObservers = lifecycleObservers }
    // A project created, renamed or archived in any listed vault (any writer, any window):
    // the Share sheet's choices follow.
    let projectFolder = (InboxProject.relativePath as NSString).deletingLastPathComponent + "/"
    let queueObserver = VaultWriteQueue.addChangeObserver { [weak self] event in
      guard let self, event.changes.contains(where: { $0.relativePath.hasPrefix(projectFolder) }),
            self.context.vaultRoots.contains(where: { DeviceIndexOwner.canonical($0) == DeviceIndexOwner.canonical(event.root) }) else { return }
      self.refreshProjectsSoon()
    }
    state.withLockUnchecked { $0.queueObserver = queueObserver }
    refreshProjectsSoon()
    let observer = Unmanaged.passUnretained(self).toOpaque()
    CFNotificationCenterAddObserver(
      CFNotificationCenterGetDarwinNotifyCenter(),
      observer,
      { _, observer, _, _, _ in
        guard let observer else { return }
        let runtime = Unmanaged<QuickCaptureRuntime>.fromOpaque(observer).takeUnretainedValue()
        runtime.emit(.capturesChanged)
        runtime.processSoon()
      },
      CaptureSignals.outboxChanged as CFString,
      nil,
      .deliverImmediately
    )
    processSoon()
  }

  public func addListener(_ listener: @escaping @Sendable (QuickCaptureRuntimeEvent) -> Void) -> UUID {
    let id = UUID()
    state.withLockUnchecked { $0.listeners[id] = listener }
    return id
  }

  public func removeListener(_ id: UUID) {
    _ = state.withLockUnchecked { $0.listeners.removeValue(forKey: id) }
  }

  private func emit(_ event: QuickCaptureRuntimeEvent) {
    let current = state.withLockUnchecked { Array($0.listeners.values) }
    for listener in current { listener(event) }
  }

  // MARK: Capture context (APP-5)

  /// A web view's vaults; the owner writes every live window's union for the extensions.
  public func publishContext(window: String, vaults: [CaptureVaultOption], lastUsedVaultRoot: String?) {
    context.publish(window: window, vaults: vaults, lastUsedVaultRoot: lastUsedVaultRoot)
    refreshProjectsSoon()
    processSoon()
  }

  public func withdrawContext(window: String) {
    context.withdraw(window: window)
  }

  /// The Share sheet's project choices, per listed vault, from the device index (READ-1):
  /// scoped to the vault a share is saved to, whichever window ran last. Debounced; a vault
  /// the index can't answer for keeps its previous choices.
  func refreshProjectsSoon() {
    let previous = state.withLockUnchecked { s -> Task<Void, Never>? in
      defer { s.projectRefresh = nil }
      return s.projectRefresh
    }
    previous?.cancel()
    let task = Task { [context] in
      try? await Task.sleep(nanoseconds: 500_000_000) // best-effort: a cancelled wait ends the pause
      guard !Task.isCancelled, let owner = PoutineDeviceIndex.owner else { return }
      for root in context.vaultRoots {
        if let projects = await owner.captureProjectChoices(root: DeviceIndexOwner.canonical(root), client: "quick-capture") {
          context.setProjects(projects, forVault: root)
        }
      }
    }
    state.withLockUnchecked { $0.projectRefresh = task }
  }

  // MARK: Capturing

  /// Typed capture: durable in the outbox before this returns.
  @discardableResult
  public func captureText(_ text: String, target: CaptureTarget? = nil, projectId: String? = nil, source: String) throws -> CaptureItem {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { throw ShareCaptureError.nothingToCapture }
    let item = try outbox.add(CaptureItem(source: source, target: target ?? .captureDefault, text: trimmed, projectId: projectId))
    emit(.capturesChanged)
    processSoon()
    return item
  }

  public var isRecording: Bool {
    state.withLockUnchecked { $0.recorder != nil }
  }

  public var recordingSnapshot: QuickCaptureRecordingSnapshot {
    state.withLockUnchecked { s in
      guard let recorder = s.recorder else { return .idle }
      return QuickCaptureRecordingSnapshot(
        state: recorder.isPaused ? "paused" : "recording",
        id: recorder.captureId,
        elapsed: recorder.elapsed,
        level: recorder.level,
        message: s.recordingMessage
      )
    }
  }

  /// Press to start. Throws `CaptureOutboxError.microphoneDenied` when the
  /// microphone is off (callers offer typing instead).
  @discardableResult
  public func startRecording(source: String, target: CaptureTarget? = nil) async throws -> String {
    if let current = state.withLockUnchecked({ $0.recorder?.captureId }) { return current }
    return try await recordingStarts.join { [self] in
      if let current = state.withLockUnchecked({ $0.recorder?.captureId }) { return current }
      return try await startRecordingAfterJoin(source: source, target: target)
    }
  }

  private func startRecordingAfterJoin(source: String, target: CaptureTarget?) async throws -> String {
    guard await PermissionRequests.microphone() else { throw CaptureOutboxError.microphoneDenied }
    // One microphone per process: refused (MicrophoneBusyError) while a window dictates.
    // The category is set under the claim lock, so playback cannot leave `.playback` in the window.
    let session = AVAudioSession.sharedInstance()
    try AudioSessionOwner.shared.claim(Self.microphoneClaimant, kind: .quickCapture) {
      try session.setCategory(.playAndRecord, mode: .default, options: [.duckOthers, .allowBluetoothHFP, .defaultToSpeaker])
    }
    let spool: CaptureAudioSpool
    do {
      spool = try outbox.startRecording(source: source, target: target ?? .captureDefault, sampleRate: QuickCaptureRecorder.sampleRate, channels: 1)
    } catch {
      AudioSessionOwner.shared.release(Self.microphoneClaimant)
      throw error
    }
    let captureId = spool.url.deletingLastPathComponent().lastPathComponent
    CaptureActiveRecordings.shared.begin(captureId)
    let recorder = QuickCaptureRecorder(captureId: captureId, spool: spool) { [weak self] event in
      self?.handle(event, captureId: captureId)
    }
    do {
      try recorder.start()
    } catch {
      recorder.stop()
      _ = SurfacedMobileFailure.optional("plugin.quick_capture_runtime.call_289", { try outbox.finishRecording(id: captureId) })
      CaptureActiveRecordings.shared.end(captureId)
      AudioSessionOwner.shared.release(Self.microphoneClaimant)
      throw error
    }
    state.withLockUnchecked { s in
      s.recorder = recorder
      s.recordingMessage = nil
    }
    await CaptureLiveActivity.start(captureId: captureId, target: (target ?? .captureDefault).rawValue, maxDuration: CaptureRecordingPolicy.standard.maxDuration)
    Self.logger.info("native.capture.recording.started", .safe(["source": .string(source)]))
    emit(.recording(recordingSnapshot))
    emit(.capturesChanged)
    return captureId
  }

  /// Press to stop: the recording is finished in the outbox (≤ 300 ms), then processed.
  @discardableResult
  public func stopRecording(message: String? = nil) async -> String? {
    guard let recorder = state.withLockUnchecked({ s -> QuickCaptureRecorder? in
      defer { s.recorder = nil }
      return s.recorder
    }) else { return nil }
    recorder.stop()
    AudioSessionOwner.shared.release(Self.microphoneClaimant)
    let captureId = recorder.captureId
    do {
      try outbox.finishRecording(id: captureId)
    } catch {
      Self.logger.exception("native.capture.recording.finish_failed", error)
    }
    CaptureActiveRecordings.shared.end(captureId)
    await CaptureLiveActivity.end(message: message ?? "Saved")
    emit(.recording(QuickCaptureRecordingSnapshot(state: "idle", id: captureId, elapsed: recorder.elapsed, level: 0, message: message)))
    emit(.capturesChanged)
    processSoon()
    return captureId
  }

  /// Press to start / press to stop from one control (Action button, widget, Control Center).
  public func toggleRecording(source: String) async throws -> Bool {
    if isRecording {
      await stopRecording()
      return false
    }
    try await startRecording(source: source)
    return true
  }

  public func cancelRecording() async {
    guard let recorder = state.withLockUnchecked({ s -> QuickCaptureRecorder? in
      defer { s.recorder = nil }
      return s.recorder
    }) else { return }
    recorder.stop()
    AudioSessionOwner.shared.release(Self.microphoneClaimant)
    _ = SurfacedMobileFailure.optional("plugin.quick_capture_runtime.call_345", { try outbox.remove(id: recorder.captureId) })
    CaptureActiveRecordings.shared.end(recorder.captureId)
    await CaptureLiveActivity.end(message: "Discarded")
    emit(.recording(.idle))
    emit(.capturesChanged)
  }

  private func handle(_ event: QuickCaptureRecorder.Event, captureId: String) {
    switch event {
    case .level:
      let now = Date()
      let due = state.withLockUnchecked { s -> Bool in
        guard now.timeIntervalSince(s.lastLevelEmit) >= 0.1 else { return false }
        s.lastLevelEmit = now
        return true
      }
      if due { emit(.recording(recordingSnapshot)) }
    case .paused(let message):
      state.withLockUnchecked { $0.recordingMessage = message }
      emit(.recording(recordingSnapshot))
      Task { await CaptureLiveActivity.update(phase: "paused", message: message) }
    case .resumed:
      state.withLockUnchecked { $0.recordingMessage = nil }
      emit(.recording(recordingSnapshot))
      Task { await CaptureLiveActivity.update(phase: "recording", message: nil) }
    case .autoStop(let message):
      Task { await self.stopRecording(message: message) }
    case .failed(let error):
      Self.logger.exception("native.capture.recording.failed", error)
      Task { await self.stopRecording(message: CaptureOutboxError.userMessage(for: error)) }
    }
  }

  // MARK: Processing

  public func processSoon() {
    Task { _ = await self.processNow() }
  }

  /// Once per process, before launch finishes: the BG processing task that finishes the
  /// outbox when a pass was cut short or left captures behind (`UIKitCaptureKeepAlive`).
  public static func installAtLaunch() {
    UIKitCaptureKeepAlive.registerAtLaunch {
      _ = await QuickCaptureRuntime.shared.processNow()
      return !QuickCaptureRuntime.shared.outbox.hasOutstandingWork
    }
  }

  /// One pass inside a keep-alive window, so it finishes with no foreground (a Watch handoff,
  /// a share, an intent that does not open the app); a cut-short pass or one that left work
  /// schedules the BG fallback (`CaptureBackgroundWork`).
  @discardableResult
  public func processNow() async -> CaptureProcessingReport {
    let outbox = outbox
    let processor = processor
    let report = await CaptureBackgroundWork.run(keepAlive: UIKitCaptureKeepAlive.shared, hasOutstandingWork: { outbox.hasOutstandingWork }) {
      await processor.processOutstanding()
    }
    if !report.saved.isEmpty || !report.failed.isEmpty { emit(.capturesChanged) }
    if !report.saved.isEmpty {
      Self.logger.info("native.capture.processed", .safe(["saved": .int(report.saved.count), "failed": .int(report.failed.count)]))
    }
    if !report.published.isEmpty || !report.publishFailed.isEmpty {
      Self.logger.info("native.capture.published", .safe(["published": .int(report.published.count), "failed": .int(report.publishFailed.count)]))
    }
    return report
  }

  public func makeNote(id: String) async throws {
    try await processor.makeNote(id: id)
    emit(.capturesChanged)
    processSoon()
  }

  public func discard(id: String) async throws {
    try await processor.discard(id: id)
    emit(.capturesChanged)
  }

  /// The resolved Capture vault (setting → last used → primary), only once it is bootstrapped.
  /// A mounted vault this process has not mounted yet (no web view ran: a Watch handoff, an
  /// intent that does not open the app, a share while Poutine was not running) is mounted
  /// here the way `PoutineVault.mountVault` mounts it, so the device index accepts it too; a
  /// vault that can't be mounted now keeps the captures pending with the reason, and only a
  /// vault gone from this device falls back to the primary, visibly (CaptureVaultLocator).
  /// A capture's @names (and dictated "for <Name>") → one person each, through the device index's
  /// person resolver (the native choosing moment, KIND-3). "me" resolves to `currentUserId` (the
  /// vault's, from the web view's capture context); a name that matches none or several people
  /// stays as text.
  static func resolveCapturePeople(_ names: [String], root: String, currentUserId: String) async -> [String: String] {
    guard let owner = PoutineDeviceIndex.owner else { return [:] }
    let client = "quick-capture-\(UUID().uuidString)"
    var people: [String: String] = [:]
    for name in names {
      if let id = await owner.resolvePerson(name, currentUserId: currentUserId, root: root, client: client).resolvedId { people[name] = id }
    }
    return people
  }

  static func resolveVaultAvailability(settings: CaptureSettingsStore) async -> CaptureVaultAvailability {
    let store = MobileRuntimeStore.shared
    let primary = await store.vaultRoot
    let wanted = settings.resolvedVaultRoot
    let name = settings.context.vaults.first { $0.root == wanted }?.name
    let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let repoId = await store.repoId
    let deviceId = await store.deviceId
    let deviceName = await store.deviceName
    let resolution = await CaptureVaultLocator.resolve(
      wanted: wanted,
      name: name,
      primary: primary,
      mounted: { root in
        guard MobileMountedVaults.registry.context(for: root) != nil else { return nil }
        return SurfacedMobileFailure.optional("plugin.quick_capture_runtime.call_459", { try MobileMountedVaults.resolveRoot(root, primary: primary) })
      },
      mount: { root in
        let vault = try await MobileMountedVaults.mount(root: root, primary: primary, claimant: MobileMountedVaults.nativeClaimant, repoId: repoId, deviceId: deviceId, deviceName: deviceName)
        return vault?.root ?? primary
      },
      currentRoot: { root in
        CaptureVaultRootLocator.currentRoot(savedRoot: root, documentsDirectory: documents) { url in
          var isDirectory: ObjCBool = false
          return FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) && isDirectory.boolValue
        }
      },
      isBootstrapped: { FileManager.default.fileExists(atPath: $0.appendingPathComponent(".poutine").path) }
    )
    switch resolution {
    case .waiting(let reason):
      return .waiting(reason: reason)
    case .vault(let root, let notice):
      if notice != nil { logger.info("native.capture.vault.fallback", .safe(["reason": .string("vault_missing")])) }
      // Each capture is one job of the vault's write queue (STORE-9); the device index takes
      // its files from the queue's change event, with or without a web layer (READ-6). "Make
      // note" asks the device index who links the task before deleting it (READ-2).
      let writer = QueuedCaptureVaultWriter(root: root) { root, ids in
        await PoutineDeviceIndex.owner?.referrerIds(of: ids, root: root.path, client: "quick-capture")
      }
      return .ready(writer, notice: notice)
    }
  }
}

/// UIApplication.isProtectedDataAvailable, readable off the main actor.
private final class ProtectedDataFlag: Sendable {
  private let stored = Mutex(true)

  var value: Bool {
    get { stored.withLock { $0 } }
    set { stored.withLock { $0 = newValue } }
  }
}

/// The recording Live Activity (Dynamic Island / Lock Screen, with Stop).
enum CaptureLiveActivity {
  static func start(captureId: String, target: String, maxDuration: TimeInterval) async {
    #if canImport(ActivityKit)
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let now = Date()
    let state = CaptureRecordingAttributes.ContentState(phase: "recording", startedAt: now, endsAt: now.addingTimeInterval(maxDuration))
    _ = SurfacedMobileFailure.optional("plugin.quick_capture_runtime.call_507", { try Activity.request(
      attributes: CaptureRecordingAttributes(captureId: captureId, target: target),
      content: ActivityContent(state: state, staleDate: now.addingTimeInterval(maxDuration + 30)),
      pushType: nil
    ) })
    #endif
  }

  static func update(phase: String, message: String?) async {
    #if canImport(ActivityKit)
    for activity in Activity<CaptureRecordingAttributes>.activities {
      var state = activity.content.state
      state.phase = phase
      state.message = message
      await activity.update(ActivityContent(state: state, staleDate: activity.content.staleDate))
    }
    #endif
  }

  static func end(message: String) async {
    #if canImport(ActivityKit)
    for activity in Activity<CaptureRecordingAttributes>.activities {
      var state = activity.content.state
      state.phase = "saved"
      state.message = message
      await activity.end(ActivityContent(state: state, staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(4)))
    }
    #endif
  }
}
