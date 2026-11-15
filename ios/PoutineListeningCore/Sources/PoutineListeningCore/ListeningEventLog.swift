import Foundation
import os
import PoutineFileProtection

public enum ListeningGrade: String, Codable, Equatable, Sendable {
  case gotIt
  case missedIt
}

/// What a player reports back (`ListeningEvent` in types.ts). Events have
/// unique ids; the TS reducer ignores ids it has applied, so a log handed over
/// twice never double-grades.
public struct ListeningEvent: Codable, Equatable, Sendable {
  public enum Payload: Equatable, Sendable {
    case graded(cardId: String, result: ListeningGrade)
    case didntGetIt(conceptSlug: String)
    case addedToQueue(conceptSlug: String)
    case conceptCompleted(conceptSlug: String)
    case position(ListeningPosition)

    public var type: String {
      switch self {
      case .graded: "graded"
      case .didntGetIt: "didntGetIt"
      case .addedToQueue: "addedToQueue"
      case .conceptCompleted: "conceptCompleted"
      case .position: "position"
      }
    }
  }

  public var id: String
  /// ISO 8601 (UTC, milliseconds), like `new Date().toISOString()`.
  public var at: String
  public var payload: Payload

  public init(id: String, at: String, payload: Payload) {
    self.id = id
    self.at = at
    self.payload = payload
  }

  public static func timestamp(_ date: Date) -> String {
    date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true, timeZone: .gmt))
  }

  private enum CodingKeys: String, CodingKey {
    case id, at, type, cardId, result, conceptSlug, position
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    at = try container.decode(String.self, forKey: .at)
    let type = try container.decode(String.self, forKey: .type)
    switch type {
    case "graded":
      payload = .graded(cardId: try container.decode(String.self, forKey: .cardId), result: try container.decode(ListeningGrade.self, forKey: .result))
    case "didntGetIt":
      payload = .didntGetIt(conceptSlug: try container.decode(String.self, forKey: .conceptSlug))
    case "addedToQueue":
      payload = .addedToQueue(conceptSlug: try container.decode(String.self, forKey: .conceptSlug))
    case "conceptCompleted":
      payload = .conceptCompleted(conceptSlug: try container.decode(String.self, forKey: .conceptSlug))
    case "position":
      payload = .position(try container.decode(ListeningPosition.self, forKey: .position))
    default:
      throw DecodingError.dataCorruptedError(forKey: .type, in: container, debugDescription: "Unknown listening event type \(type)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(id, forKey: .id)
    try container.encode(at, forKey: .at)
    try container.encode(payload.type, forKey: .type)
    switch payload {
    case let .graded(cardId, result):
      try container.encode(cardId, forKey: .cardId)
      try container.encode(result, forKey: .result)
    case let .didntGetIt(conceptSlug), let .addedToQueue(conceptSlug), let .conceptCompleted(conceptSlug):
      try container.encode(conceptSlug, forKey: .conceptSlug)
    case let .position(position):
      try container.encode(position, forKey: .position)
    }
  }
}

/// The player's event log: appended by the core, persisted to disk on every
/// append so it survives app suspension and termination, and emptied by the
/// JS bridge (`drainEvents`). Only the newest undrained `position` event is
/// kept (resume needs the latest one only), so a long walk with the WebView
/// suspended cannot grow the log without bound. Thread-safe.
public final class ListeningEventLog: Sendable {
  private struct FileContents: Codable {
    static let format = "poutine.listening_event_log.v1"
    var format: String
    var events: [ListeningEvent]
  }

  public let fileURL: URL?

  /// Events and the last persist failure. `Error` is not Sendable, so the lock's state is unchecked.
  private struct State {
    var storage: [ListeningEvent]
    var lastPersistError: Error?
  }

  private let state: OSAllocatedUnfairLock<State>

  /// The last write error, if persisting failed (events are still kept in memory).
  public var lastPersistError: Error? { state.withLockUnchecked { $0.lastPersistError } }

  /// Loads the log at `fileURL` (nil = in memory only). A missing file starts empty. An unreadable
  /// file starts empty and sets `lastPersistError` (CH11); events stay in memory after that.
  public init(fileURL: URL?) {
    self.fileURL = fileURL
    var storage: [ListeningEvent] = []
    var lastPersistError: Error?
    if let fileURL {
      do {
        let data = try Data(contentsOf: fileURL)
        let contents = try JSONDecoder().decode(FileContents.self, from: data)
        storage = contents.format == FileContents.format ? contents.events : []
      } catch {
        let ns = error as NSError
        let missing = ns.domain == NSCocoaErrorDomain && (ns.code == CocoaError.fileReadNoSuchFile.rawValue || ns.code == CocoaError.fileNoSuchFile.rawValue)
          || ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOENT)
        if !missing { lastPersistError = error }
      }
    }
    state = OSAllocatedUnfairLock(uncheckedState: State(storage: storage, lastPersistError: lastPersistError))
  }

  /// The default on-disk location: Application Support/PoutineListening/events.json.
  public static func defaultFileURL(fileManager: FileManager = .default) -> URL? {
    guard let support = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
    return support.appendingPathComponent("PoutineListening", isDirectory: true).appendingPathComponent("events.json")
  }

  public var events: [ListeningEvent] {
    state.withLockUnchecked { $0.storage }
  }

  public var count: Int {
    state.withLockUnchecked { $0.storage.count }
  }

  public func append(_ event: ListeningEvent) {
    state.withLockUnchecked { state in
      if case .position = event.payload {
        state.storage.removeAll { if case .position = $0.payload { true } else { false } }
      }
      state.storage.append(event)
      persistLocked(&state)
    }
  }

  /// Returns every event and empties the log (on disk too).
  public func drain() -> [ListeningEvent] {
    state.withLockUnchecked { state in
      let drained = state.storage
      state.storage = []
      persistLocked(&state)
      return drained
    }
  }

  private func persistLocked(_ state: inout State) {
    guard let fileURL else { return }
    do {
      try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
      let data = try JSONEncoder().encode(FileContents(format: FileContents.format, events: state.storage))
      // Written while the phone is locked during a walk: readable after first unlock.
      try VaultFileAccess.replace(data, at: fileURL, options: VaultFileProtection.atomicWriteOptions)
      state.lastPersistError = nil
    } catch {
      state.lastPersistError = error
    }
  }
}
