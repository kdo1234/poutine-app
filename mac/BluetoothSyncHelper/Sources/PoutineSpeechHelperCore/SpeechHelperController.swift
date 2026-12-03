import Foundation
import os
import PoutineFoundationModels
import PoutineLogging
import PoutineSpeechCore

// The Mac speech helper's command loop (shared/contracts/native/speech-helper.json).
// One long-running process per app run, fed 16 kHz PCM from the renderer, so
// there is no per-call process start, codesign or model reload, and audio
// never touches disk. Every failure is reported as an `error` event — the
// renderer never sees a silent "no speech". The same process also serves
// Apple Foundation Models (`llm*` commands, SpeechHelperController+LLM.swift,
// E3): one long-lived helper for speech and the on-device LLM. It also reads
// page images with Apple Vision (`prepareRecognition`, `recognizePage`, `correctDocument`,
// SpeechHelperController+PageRecognition.swift).

/// Availability as reported on the wire (`EngineAvailabilityState` values).
public struct SpeechHelperAvailability: Equatable, Sendable {
  public var state: String
  public var languages: [String]
  public var managedBySystem: Bool
  public var reasonCode: SpeechAvailabilityReasonCode?

  public init(state: String, languages: [String] = [], managedBySystem: Bool = true, reasonCode: SpeechAvailabilityReasonCode? = nil) {
    self.state = state
    self.languages = languages
    self.managedBySystem = managedBySystem
    self.reasonCode = reasonCode
  }
}

/// A failure with a `SpeechErrorCode` for the renderer.
public struct SpeechHelperFailure: Error, Equatable, LocalizedError {
  public var message: String
  public var code: String

  public init(_ message: String, code: String = "unknown") {
    self.message = message
    self.code = code
  }

  public var errorDescription: String? {
    message
  }
}

public protocol SpeechHelperSession: AnyObject, Sendable {
  /// 16 kHz mono Int16LE samples.
  func append(pcm: Data)
  /// Finalize everything heard; all updates are delivered before it returns.
  func finish() async
  func cancel() async
}

public protocol SpeechHelperEngine: Sendable {
  var id: String { get }
  func availability(language: String?) async -> SpeechHelperAvailability
  func prepare(language: String?, onProgress: @escaping @Sendable (Double?) -> Void) async throws
  func startSession(
    language: String?,
    partials: Bool,
    onUpdate: @escaping @Sendable (SpeechTranscriptUpdate) -> Void,
    onError: @escaping @Sendable (Error) -> Void
  ) async throws -> SpeechHelperSession
}

/// Serializes stdout lines (updates arrive from engine tasks).
public final class SpeechHelperEventWriter: Sendable {
  private static let logger = PoutineNativeLogger(category: "speech-helper")
  private let lock = OSAllocatedUnfairLock()
  private let write: @Sendable (Data) -> Void
  private let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return encoder
  }()

  public init(write: @escaping @Sendable (Data) -> Void) {
    self.write = write
  }

  public static func standardOutput() -> SpeechHelperEventWriter {
    SpeechHelperEventWriter { data in
      FileHandle.standardOutput.write(data)
    }
  }

  public func emit(_ event: SpeechHelperEvent) {
    lock.withLockUnchecked {
      let data: Data
      do {
        data = try encoder.encode(event)
      } catch {
        Self.logger.exception("speech_helper.encode_event", error)
        return
      }
      var line = data
      line.append(0x0A)
      write(line)
    }
  }
}

public actor SpeechHelperController {
  public static let protocolVersion = 1

  private let engine: SpeechHelperEngine
  let writer: SpeechHelperEventWriter
  private var activeId: String?
  private var activeSession: SpeechHelperSession?
  /// Apple Foundation Models; nil answers `unsupported` (E3).
  let llm: (any FoundationModelsEngine)?
  /// Running `llmGenerate` requests by id (`token` tells a reused id apart).
  var generations: [String: (token: UUID, task: Task<Void, Never>)] = [:]

  public init(engine: SpeechHelperEngine, llm: (any FoundationModelsEngine)? = nil, writer: SpeechHelperEventWriter) {
    self.engine = engine
    self.llm = llm
    self.writer = writer
  }

  public func announceReady() {
    writer.emit(SpeechHelperEvent(kind: .ready, version: Self.protocolVersion, engine: engine.id))
  }

  /// Handles one stdin line. Returns false for `shutdown`.
  public func handle(line: Data) async -> Bool {
    let command: SpeechHelperCommand
    do {
      command = try JSONDecoder().decode(SpeechHelperCommand.self, from: line)
    } catch {
      writer.emit(SpeechHelperEvent(kind: .error, message: "Speech helper could not read a command: \(error.localizedDescription)", fatal: false, code: "unknown"))
      return true
    }
    return await handle(command)
  }

  public func handle(_ command: SpeechHelperCommand) async -> Bool {
    switch command.command {
    case .start:
      await start(command)
    case .pcm:
      guard command.id == activeId, let session = activeSession else { return true }
      guard let encoded = command.data, let data = Data(base64Encoded: encoded) else {
        writer.emit(SpeechHelperEvent(kind: .error, id: command.id, message: "Speech helper received malformed audio.", fatal: false, code: "unknown"))
        return true
      }
      session.append(pcm: data)
    case .stop:
      await end(id: command.id, finalize: true)
    case .cancel:
      await end(id: command.id, finalize: false)
    case .availability:
      let availability = await engine.availability(language: command.language)
      writer.emit(SpeechHelperEvent(
        kind: .availability,
        id: command.id,
        state: availability.state,
        languages: availability.languages,
        managedBySystem: availability.managedBySystem,
        reasonCode: availability.reasonCode,
        engine: engine.id
      ))
    case .prepare:
      await prepare(command)
    case .shutdown:
      cancelAllGenerations()
      await end(id: activeId ?? "", finalize: false)
      return false
    case .llmAvailability:
      llmAvailability(id: command.id)
    case .llmGenerate:
      llmGenerate(command)
    case .llmCancel:
      llmCancel(id: command.id)
    case .recognizePage:
      recognizePage(command)
    case .correctDocument:
      correctDocument(command)
    case .prepareRecognition:
      prepareRecognition(command)
    }
    return true
  }

  private func start(_ command: SpeechHelperCommand) async {
    if let previous = activeId {
      await end(id: previous, finalize: false)
    }
    let id = command.id
    let writer = writer
    do {
      let session = try await engine.startSession(
        language: command.language,
        partials: command.partials ?? true,
        onUpdate: { update in
          switch update {
          case .volatile(let text): writer.emit(SpeechHelperEvent(kind: .volatile, id: id, text: text))
          case .final(let text): writer.emit(SpeechHelperEvent(kind: .final, id: id, text: text))
          }
        },
        onError: { error in
          let failure = Self.failure(error)
          writer.emit(SpeechHelperEvent(kind: .error, id: id, message: failure.message, fatal: true, code: failure.code))
        }
      )
      activeId = id
      activeSession = session
      writer.emit(SpeechHelperEvent(kind: .started, id: id, engine: engine.id))
    } catch {
      let failure = Self.failure(error)
      writer.emit(SpeechHelperEvent(kind: .error, id: id, message: failure.message, fatal: true, code: failure.code))
      writer.emit(SpeechHelperEvent(kind: .ended, id: id))
    }
  }

  private func end(id: String, finalize: Bool) async {
    guard id == activeId, let session = activeSession else {
      // Unknown or already finished session: still answer so the caller
      // never waits forever.
      writer.emit(SpeechHelperEvent(kind: .ended, id: id))
      return
    }
    activeId = nil
    activeSession = nil
    if finalize {
      await session.finish()
    } else {
      await session.cancel()
    }
    writer.emit(SpeechHelperEvent(kind: .ended, id: id))
  }

  private func prepare(_ command: SpeechHelperCommand) async {
    let id = command.id
    guard command.consentToSystemDownload == true else {
      writer.emit(SpeechHelperEvent(
        kind: .error,
        id: id,
        message: speechSystemDownloadMessage(surface: .mac, recordingKept: false),
        fatal: true,
        code: "asset-missing"
      ))
      return
    }
    let writer = writer
    do {
      try await engine.prepare(language: command.language) { fraction in
        writer.emit(SpeechHelperEvent(kind: .progress, id: id, fraction: fraction ?? -1))
      }
      writer.emit(SpeechHelperEvent(kind: .prepared, id: id))
    } catch {
      let failure = Self.failure(error)
      writer.emit(SpeechHelperEvent(kind: .error, id: id, message: failure.message, fatal: true, code: failure.code))
    }
  }

  static func failure(_ error: Error) -> SpeechHelperFailure {
    if let failure = error as? SpeechHelperFailure { return failure }
    let message = error.localizedDescription
    let lowered = message.lowercased()
    if lowered.contains("not support") || lowered.contains("unsupported") { return SpeechHelperFailure(message, code: "unsupported-locale") }
    if lowered.contains("asset") || lowered.contains("not installed") { return SpeechHelperFailure(message, code: "asset-missing") }
    if lowered.contains("authoriz") || lowered.contains("permission") { return SpeechHelperFailure(message, code: "permission-speech") }
    return SpeechHelperFailure(message.isEmpty ? "Speech recognition failed." : message)
  }
}

/// Deterministic engine for protocol tests (`POUTINE_SPEECH_HELPER_ENGINE=echo`):
/// reports how many samples it heard, as a volatile per chunk and one final.
public struct EchoSpeechHelperEngine: SpeechHelperEngine {
  public let id = "echo"

  public init() {}

  public func availability(language: String?) async -> SpeechHelperAvailability {
    SpeechHelperAvailability(state: "ready", languages: [language ?? "en-US"], managedBySystem: false)
  }

  public func prepare(language: String?, onProgress: @escaping @Sendable (Double?) -> Void) async throws {
    onProgress(0.5)
    onProgress(1)
  }

  public func startSession(
    language: String?,
    partials: Bool,
    onUpdate: @escaping @Sendable (SpeechTranscriptUpdate) -> Void,
    onError: @escaping @Sendable (Error) -> Void
  ) async throws -> SpeechHelperSession {
    if language == "xx-FAIL" {
      throw SpeechHelperFailure("On-device speech recognition does not support xx-FAIL yet.", code: "unsupported-locale")
    }
    return EchoSession(partials: partials, onUpdate: onUpdate)
  }

  final class EchoSession: SpeechHelperSession, Sendable {
    private let samples = OSAllocatedUnfairLock(initialState: 0)
    private let partials: Bool
    private let onUpdate: @Sendable (SpeechTranscriptUpdate) -> Void

    init(partials: Bool, onUpdate: @escaping @Sendable (SpeechTranscriptUpdate) -> Void) {
      self.partials = partials
      self.onUpdate = onUpdate
    }

    func append(pcm: Data) {
      let total = samples.withLock { samples -> Int in
        samples += pcm.count / 2
        return samples
      }
      if partials { onUpdate(.volatile("heard \(total) samples")) }
    }

    func finish() async {
      let total = samples.withLock { $0 }
      onUpdate(.final("Heard \(total) samples."))
    }

    func cancel() async {}
  }
}
