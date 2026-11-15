import Foundation
import PoutineSyncCore

/// Turns a recording into text on this device (E2's SpeechAnalyzer engine in the app).
public protocol CaptureTranscribing: Sendable {
  func transcribe(audioURL: URL) async throws -> String
}

/// Writes into the resolved capture vault. The app's implementation runs each change as one
/// job of the vault's write queue, so the web layer, the device index and sync see it.
public protocol CaptureVaultWriting: Sendable {
  var rootPath: String { get }
  /// Applies one capture's change as one write job: every rule is checked against the files on
  /// disk first, then all of it is written, or nothing (`.refused`).
  func apply(_ change: CaptureVaultChange) async throws -> CaptureVaultChangeOutcome
  /// The objects in this vault that reference any of `ids`, nil when that is unknown (READ-2).
  func referrers(of ids: [String]) async -> [String]?
}

/// Plain file-system vault writer (atomic writes through `VaultStagedWrite`, paths confined to
/// the root), for tests and the chaos worker: the root's only writer, one `apply` at a time (the
/// processor serialises them), so each `apply` first sweeps what a killed write left staged.
/// `referrers` answers the referrer check (unknown by default: fail closed).
public struct CaptureDirectoryVaultWriter: CaptureVaultWriting {
  /// A step of `apply` (tests fail or kill the process at one).
  public enum Step: Sendable {
    case willWrite(String)
    /// The file's bytes are staged (complete), the target not replaced yet.
    case staged(String)
    case didWrite(String)
    case willRemove(String)
  }

  public let root: URL
  private let referrerLookup: @Sendable ([String]) -> [String]?
  private let observe: @Sendable (Step) throws -> Void

  public init(
    root: URL,
    referrers: @escaping @Sendable ([String]) -> [String]? = { _ in nil },
    observe: @escaping @Sendable (Step) throws -> Void = { _ in }
  ) {
    self.root = root.standardizedFileURL
    self.referrerLookup = referrers
    self.observe = observe
  }

  public var rootPath: String { root.path }

  public func url(for relativePath: String) throws -> URL {
    do {
      return try VaultPathContainment.lexicalURL(relativePath, in: root)
    } catch {
      throw CaptureOutboxError.writeFailed(relativePath)
    }
  }

  public func apply(_ change: CaptureVaultChange) async throws -> CaptureVaultChangeOutcome {
    let decision = try CaptureVaultChangeDecision.decide(change) { path in
      let url = try url(for: path)
      return FileManager.default.fileExists(atPath: url.path) ? try Data(contentsOf: url) : nil
    }
    switch decision {
    case .refuse(let refusal, _):
      return .refused(refusal)
    case .write(let plan):
      VaultStagedWrite.sweep(root: root)
      for write in plan.writes {
        try observe(.willWrite(write.path))
        let url = try url(for: write.path)
        try VaultStagedWrite.write(write.data, to: url, root: root) { try observe(.staged(write.path)) }
        try observe(.didWrite(write.path))
      }
      for path in plan.removals {
        try observe(.willRemove(path))
        let url = try url(for: path)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
      }
      return .applied(written: plan.writes.map(\.path), kept: plan.kept, removed: plan.removals)
    }
  }

  public func referrers(of ids: [String]) async -> [String]? {
    referrerLookup(ids)
  }
}

/// What one saved capture changed in its vault, handed to the app so the
/// capture ends up like an in-app save: committed and in the index.
public struct CaptureVaultPublication: Equatable, Sendable {
  public var captureId: String
  public var vaultRoot: String

  public init(captureId: String, vaultRoot: String) {
    self.captureId = captureId
    self.vaultRoot = vaultRoot
  }
}

/// Commits a saved capture (one commit per capture). Its files already reached the device
/// index (and a running web layer) from the write queue's change event, so publishing is
/// only the commit, which then syncs. Must be idempotent: a kill after it ran but before
/// the outbox recorded it repeats it (committing an unchanged tree is a no-op).
public protocol CaptureVaultPublishing: Sendable {
  func publish(_ publication: CaptureVaultPublication) async throws
}

/// The capture vault a pass writes to, or why captures wait for it.
public enum CaptureVaultAvailability: Sendable {
  /// Write here; `notice` says why it is not the vault the setting names (shown on the rows).
  case ready(any CaptureVaultWriting, notice: String?)
  /// Keep captures pending; `reason` (when known) is shown on their rows.
  case waiting(reason: String?)
}

public struct CaptureProcessingReport: Equatable, Sendable {
  public var saved: [String] = []
  public var failed: [String: String] = [:]
  /// Saved captures committed and handed to the index in this pass.
  public var published: [String] = []
  /// Saved captures whose commit/index hand-off failed (retried on the next pass).
  public var publishFailed: [String: String] = [:]
  /// Protected data (the vault) is unavailable until the phone is unlocked.
  public var waitingForUnlock = false
  /// No capture vault resolved yet (no vault opened on this device).
  public var waitingForVault = false

  public init() {}
}

public enum CaptureProcessingError: Error, Equatable, LocalizedError {
  case nothingHeard
  case cannotConvert(String)
  case waitingForVault
  /// "Make note" could not learn whether other objects link the task (READ-2: unknown blocks the delete).
  case referrersUnknown
  /// "Make note" would delete a task other objects link to.
  case taskIsLinked(count: Int)

  public var errorDescription: String? {
    switch self {
    case .nothingHeard: "No speech was recognised in the recording. Retry, or discard it."
    case .cannotConvert(let id): "Capture \(id) can't be made into a note."
    case .waitingForVault: "Open a vault in Poutine first; the capture is kept until then."
    case .referrersUnknown: "Poutine can't check yet whether anything links to this task, so it was kept as a task. Try again in a moment."
    case .taskIsLinked(let count): "\(count == 1 ? "Another object links" : "\(count) other objects link") to this task, so it was kept as a task."
    }
  }
}

/// Processes the outbox into the capture vault: transcribe (on device) →
/// save the transcript in the outbox → delete the audio → write the vault
/// objects → mark saved. Every step is retryable and idempotent (object ids
/// come from the capture id), so a kill at any point loses nothing and
/// duplicates nothing. Passes are serialised (see `acquire`).
public actor CaptureProcessor {
  public typealias VaultProvider = @Sendable () async -> (any CaptureVaultWriting)?
  public typealias AvailabilityProvider = @Sendable () async -> CaptureVaultAvailability

  private let outbox: CaptureOutbox
  private let transcriber: any CaptureTranscribing
  private let availability: AvailabilityProvider
  private let isProtectedDataAvailable: @Sendable () -> Bool
  private let now: @Sendable () -> Date
  private let publisher: (any CaptureVaultPublishing)?
  private let onSaved: (@Sendable (CaptureItem) async -> Void)?
  private let resolvePeople: PeopleResolver
  private let quickAdd: QuickAddReader

  /// A capture's names → the one person each resolves to in the vault at `root` (absent when none
  /// or several match, KIND-3). The app answers through the device index.
  public typealias PeopleResolver = @Sendable (_ names: [String], _ root: String) async -> [String: String]

  /// `vault`: the capture vault's writer, nil while there is none (no reason shown).
  public init(
    outbox: CaptureOutbox,
    transcriber: any CaptureTranscribing,
    vault: @escaping VaultProvider,
    isProtectedDataAvailable: @escaping @Sendable () -> Bool = { true },
    now: @escaping @Sendable () -> Date = { Date() },
    publisher: (any CaptureVaultPublishing)? = nil,
    onSaved: (@Sendable (CaptureItem) async -> Void)? = nil,
    resolvePeople: @escaping PeopleResolver = { _, _ in [:] },
    quickAdd: QuickAddReader = .shared
  ) {
    self.init(
      outbox: outbox,
      transcriber: transcriber,
      availability: { (await vault()).map { .ready($0, notice: nil) } ?? .waiting(reason: nil) },
      isProtectedDataAvailable: isProtectedDataAvailable,
      now: now,
      publisher: publisher,
      onSaved: onSaved,
      resolvePeople: resolvePeople,
      quickAdd: quickAdd
    )
  }

  /// `availability`: the capture vault's writer, or why captures wait for it.
  public init(
    outbox: CaptureOutbox,
    transcriber: any CaptureTranscribing,
    availability: @escaping AvailabilityProvider,
    isProtectedDataAvailable: @escaping @Sendable () -> Bool = { true },
    now: @escaping @Sendable () -> Date = { Date() },
    publisher: (any CaptureVaultPublishing)? = nil,
    onSaved: (@Sendable (CaptureItem) async -> Void)? = nil,
    resolvePeople: @escaping PeopleResolver = { _, _ in [:] },
    quickAdd: QuickAddReader = .shared
  ) {
    self.resolvePeople = resolvePeople
    self.quickAdd = quickAdd
    self.outbox = outbox
    self.transcriber = transcriber
    self.availability = availability
    self.isProtectedDataAvailable = isProtectedDataAvailable
    self.now = now
    self.publisher = publisher
    self.onSaved = onSaved
  }

  /// An actor re-enters at every `await`: launch, foreground, unlock and a new
  /// capture each start a pass, and without this they overlapped, writing and
  /// publishing the same capture two or three times. Passes and "Make note" run
  /// one at a time, in call order.
  private var busy = false
  private var waiting: [CheckedContinuation<Void, Never>] = []
  /// Captures a discard is waiting to remove: a pass never saves them.
  private var discarding: Set<String> = []

  private func acquire() async {
    guard busy else {
      busy = true
      return
    }
    await withCheckedContinuation { waiting.append($0) }
  }

  private func release() {
    if waiting.isEmpty {
      busy = false
    } else {
      waiting.removeFirst().resume()
    }
  }

  /// Processes every outstanding capture, oldest first, then publishes every
  /// saved capture not published yet (a failed or interrupted hand-off).
  public func processOutstanding() async -> CaptureProcessingReport {
    await acquire()
    defer { release() }
    var report = CaptureProcessingReport()
    let outstanding = outbox.outstandingItems().filter { $0.state != .recording }
    guard !outstanding.isEmpty || !unpublishedItems().isEmpty else { return report }
    guard isProtectedDataAvailable() else {
      report.waitingForUnlock = true
      return report
    }
    await publishUnpublished(into: &report)
    guard !outstanding.isEmpty else { return report }
    let writer: any CaptureVaultWriting
    let notice: String?
    switch await availability() {
    case .waiting(let reason):
      report.waitingForVault = true
      // The rows say why (never a silent reroute to another vault); still pending, not failed.
      for item in outstanding where item.notice != reason {
        _ = SurfacedMobileFailure.optional("mobile.capture_processor.update", { try outbox.update(id: item.id) { $0.notice = reason } })
      }
      return report
    case .ready(let ready, let readyNotice):
      writer = ready
      notice = readyNotice
    }
    for item in outstanding where !discarding.contains(item.id) {
      // An expired background task cancels the pass: it stops between captures (each write
      // is whole), and the next run finishes the rest.
      if Task.isCancelled { break }
      do {
        guard let saved = try await process(item, writer: writer, notice: notice) else { continue }
        report.saved.append(saved.id)
        await publish(saved, into: &report)
      } catch {
        let message = CaptureOutboxError.userMessage(for: error)
        let code = CaptureOutboxError.errorCode(for: error)
        report.failed[item.id] = message
        _ = SurfacedMobileFailure.optional("mobile.capture_processor.update_2", { try outbox.update(id: item.id) { failed in
          failed.state = .failed
          failed.attempts += 1
          failed.lastError = message
          failed.lastErrorCode = code
        } })
      }
    }
    return report
  }

  /// "Make note": a pending capture just changes target; a saved task is
  /// rewritten as a note (its linked note keeps the same id) and the task file removed.
  @discardableResult
  public func makeNote(id: String) async throws -> CaptureItem {
    await acquire()
    defer { release() }
    guard let item = outbox.item(id: id) else { throw CaptureOutboxError.unknownCapture(id) }
    guard item.target == .task || item.target == .note else { throw CaptureProcessingError.cannotConvert(id) }
    if item.isOutstanding {
      return try outbox.update(id: id) { $0.target = .note }
    }
    guard item.target == .task, let saved = item.saved else { return item }
    guard case .ready(let writer, _) = await availability(), writer.rootPath == saved.vaultRoot else { throw CaptureProcessingError.waitingForVault }
    var converted = item
    converted.target = .note
    let attachmentURL = { (attachment: CaptureAttachment) in self.outbox.attachmentURL(captureId: id, attachment: attachment) }
    let plan = try CaptureObjectFiles.plan(for: converted, quickAdd: quickAdd, attachmentURL: attachmentURL)
    // What the capture wrote (the plan is pure): the files Make note may replace or remove
    // only while they still hold exactly that (compare-before-write, READ-3).
    let original = try CaptureObjectFiles.plan(for: item, quickAdd: quickAdd, attachmentURL: attachmentURL)
    let taskDirectory = try QuickCaptureRules.objectDescriptor(for: .task).vaultDirectory
    let removals = original.files.filter { file in
      saved.relativePaths.contains(file.relativePath) && file.relativePath.hasPrefix("\(taskDirectory)/") && !plan.files.contains(where: { $0.relativePath == file.relativePath })
    }
    // READ-2: the task is deleted only when nothing else links to it (the capture's own linked
    // note, rewritten here, does not count); unknown blocks it.
    if !removals.isEmpty {
      guard let referrers = await writer.referrers(of: [original.objectId]) else { throw CaptureProcessingError.referrersUnknown }
      let others = referrers.filter { $0 != plan.objectId && $0 != original.objectId }
      guard others.isEmpty else { throw CaptureProcessingError.taskIsLinked(count: others.count) }
    }
    let writes = try plan.files.map { file -> CaptureFileWrite in
      guard let before = original.files.first(where: { $0.relativePath == file.relativePath && !$0.onlyIfMissing }) else { return file.createWrite }
      return CaptureFileWrite(relativePath: file.relativePath, content: file.content, rule: .replace(expected: try before.createWrite.data()))
    }
    let change = CaptureVaultChange(
      captureId: id,
      writes: writes,
      removals: try removals.map { CaptureFileRemoval(relativePath: $0.relativePath, expected: try $0.createWrite.data()) }
    )
    let outcome = try await writer.apply(change)
    if case .refused(let refusal) = outcome { throw CaptureVaultChangeError.refused(refusal) }
    let removed = removals.map(\.relativePath)
    let updated = try outbox.update(id: id) { updated in
      updated.target = .note
      updated.saved = CaptureSavedObject(objectId: plan.objectId, target: .note, relativePaths: plan.files.map(\.relativePath), vaultRoot: writer.rootPath, savedAt: self.now(), removedPaths: removed)
    }
    var report = CaptureProcessingReport()
    await publish(updated, into: &report)
    return outbox.item(id: id) ?? updated
  }

  /// Discard a capture the user no longer wants (its audio goes with it). Serialised with the
  /// passes (`acquire`): a discard during a pass waits for it, so it never removes the outbox
  /// entry of a capture the pass is still writing (the capture would land with no row left to
  /// show or undo it).
  public func discard(id: String) async throws {
    // Marked before waiting: a pass working on this capture skips or undoes its write.
    discarding.insert(id)
    await acquire()
    defer {
      discarding.remove(id)
      release()
    }
    try outbox.remove(id: id)
  }

  /// The capture, saved; nil when it was discarded while this pass worked on it (its files undone).
  private func process(_ original: CaptureItem, writer: any CaptureVaultWriting, notice: String?) async throws -> CaptureItem? {
    var item = original
    if item.needsTranscription {
      guard let audioURL = outbox.audioURL(for: item) else { throw CaptureOutboxError.unknownCapture(item.id) }
      let transcript = try await transcriber.transcribe(audioURL: audioURL).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !transcript.isEmpty else { throw CaptureProcessingError.nothingHeard }
      let transcribedAt = now()
      // The transcript is durable in the outbox before the audio goes.
      item = try outbox.update(id: item.id) { pending in
        pending.text = pending.text.isEmpty ? transcript : pending.text + "\n\n" + transcript
        pending.transcribedAt = transcribedAt
      }
    }
    if item.audio != nil, item.transcribedAt != nil {
      item = try outbox.deleteAudio(id: item.id)
    }
    if item.target == .task, item.quickAddPeople == nil,
       let names = quickAdd.names(item.text, today: CaptureObjectFiles.localDay(item.createdAt), spoken: item.transcribedAt != nil),
       !names.isEmpty {
      // The capture's names resolve once, here (KIND-3), and are durable before any plan reads them.
      let people = await resolvePeople(names, writer.rootPath)
      item = try outbox.update(id: item.id) { $0.quickAddPeople = people }
    }
    let plan = try CaptureObjectFiles.plan(for: item, quickAdd: quickAdd) { outbox.attachmentURL(captureId: item.id, attachment: $0) }
    // One job, create-only: a retry (the outbox's `saved` update failed after the write)
    // finds its own files and leaves them, edits included, instead of writing over them.
    guard !discarding.contains(item.id) else { return nil }
    let creation = plan.creation(captureId: item.id)
    let outcome = try await writer.apply(creation)
    if case .refused(let refusal) = outcome { throw CaptureVaultChangeError.refused(refusal) }
    if discarding.contains(item.id) {
      // Discarded during the write: take back exactly what this write created (unchanged files only).
      if case .applied(let written, _, _) = outcome {
        let removals = try creation.writes.filter { written.contains($0.relativePath) }
          .map { CaptureFileRemoval(relativePath: $0.relativePath, expected: try $0.data()) }
        _ = try await writer.apply(CaptureVaultChange(captureId: item.id, writes: [], removals: removals))
      }
      return nil
    }
    let savedAt = now()
    let saved = try outbox.update(id: item.id) { done in
      done.state = .saved
      done.attempts += 1
      done.lastError = nil
      done.lastErrorCode = nil
      done.notice = notice
      done.saved = CaptureSavedObject(objectId: plan.objectId, target: plan.target, relativePaths: plan.files.map(\.relativePath), vaultRoot: writer.rootPath, savedAt: savedAt)
    }
    _ = SurfacedMobileFailure.optional("mobile.capture_processor.remove_item", absentIfMissing: true, { try FileManager.default.removeItem(at: outbox.captureDirectory(item.id).appendingPathComponent(CaptureOutbox.attachmentsDirectoryName)) })
    await onSaved?(saved)
    return saved
  }

  /// Saved captures whose files were never committed/indexed (publishing failed,
  /// the app died first, or they were saved before publishing existed).
  private func unpublishedItems() -> [CaptureItem] {
    guard publisher != nil else { return [] }
    return outbox.allItems().filter { $0.state == .saved && $0.saved != nil && $0.saved?.publishedAt == nil }
  }

  private func publishUnpublished(into report: inout CaptureProcessingReport) async {
    for item in unpublishedItems() {
      await publish(item, into: &report)
    }
  }

  /// Commit + index hand-off for one saved capture. A failure leaves the capture
  /// saved (its files are in the vault) and unpublished, for the next pass.
  private func publish(_ item: CaptureItem, into report: inout CaptureProcessingReport) async {
    guard let publisher, let saved = item.saved, saved.publishedAt == nil else { return }
    let publication = CaptureVaultPublication(captureId: item.id, vaultRoot: saved.vaultRoot)
    do {
      try await publisher.publish(publication)
      let publishedAt = now()
      _ = try outbox.update(id: item.id) { published in
        published.saved?.publishedAt = publishedAt
      }
      report.published.append(item.id)
    } catch {
      report.publishFailed[item.id] = CaptureOutboxError.userMessage(for: error)
    }
  }
}
