import Foundation

public enum ListeningWatchStateError: Error, Equatable, LocalizedError {
  case notAState
  case invalidFormat(String)
  case invalidStatus(String)

  public var errorDescription: String? {
    switch self {
    case .notAState: "Not a listening state message"
    case .invalidFormat(let format): "Unsupported listening state format: \(format)"
    case .invalidStatus(let status): "Unknown listening status: \(status)"
    }
  }
}

/// The compact player state the iPhone sends the Watch whenever it changes
/// (slice E of docs/learn/listening-mode-design.md). It rides the app's one
/// WCSession: as the application context (latest wins, delivered in the
/// background and read at launch) and, while the Watch app is reachable, as a
/// live message too. Property-list values only.
///
/// Only what the Watch Listening screen shows: no elapsed time, so playback
/// progress never generates traffic.
public struct ListeningWatchState: Equatable, Sendable {
  public static let format = "poutine.listening_state.v1"
  public static let messageValue = "listeningState"
  /// The section shown in the quiz pause.
  public static let awaitingAnswerSection = "Your answer?"

  public var status: ListeningPlaybackStatus
  /// The quiz pause: the Watch shows Got it / Missed it.
  public var awaitingAnswer: Bool
  public var programId: String?
  public var chapterIndex: Int
  public var chapterCount: Int
  public var chapterTitle: String?
  /// What part of the chapter is playing ("How it works", "Question", "Answer").
  public var sectionTitle: String?
  public var segmentKind: ListeningSegmentKind?
  /// iPhone clock when sent, in ms: the Watch drops a state older than the one it has.
  public var sentAtMs: Int64

  public init(
    status: ListeningPlaybackStatus,
    awaitingAnswer: Bool = false,
    programId: String? = nil,
    chapterIndex: Int = 0,
    chapterCount: Int = 0,
    chapterTitle: String? = nil,
    sectionTitle: String? = nil,
    segmentKind: ListeningSegmentKind? = nil,
    sentAtMs: Int64 = 0
  ) {
    self.status = status
    self.awaitingAnswer = awaitingAnswer
    self.programId = programId
    self.chapterIndex = chapterIndex
    self.chapterCount = chapterCount
    self.chapterTitle = chapterTitle
    self.sectionTitle = sectionTitle
    self.segmentKind = segmentKind
    self.sentAtMs = sentAtMs
  }

  public init(snapshot: ListeningPlayerSnapshot, sentAt: Date) {
    let loaded = snapshot.programId != nil && snapshot.status != .idle
    self.init(
      status: snapshot.status,
      awaitingAnswer: loaded && snapshot.awaitingAnswer,
      programId: loaded ? snapshot.programId : nil,
      chapterIndex: loaded ? snapshot.chapterIndex : 0,
      chapterCount: loaded ? snapshot.chapterCount : 0,
      chapterTitle: loaded ? snapshot.chapterTitle : nil,
      sectionTitle: loaded ? Self.sectionTitle(
        chapterTitle: snapshot.chapterTitle,
        segmentTitle: snapshot.segmentTitle,
        segmentKind: snapshot.segmentKind,
        awaitingAnswer: snapshot.awaitingAnswer
      ) : nil,
      segmentKind: loaded ? snapshot.segmentKind : nil,
      sentAtMs: Self.milliseconds(sentAt)
    )
  }

  /// A walk is loaded and not over: the Watch opens to Listening.
  public var isWalkActive: Bool {
    programId != nil && (status == .playing || status == .paused)
  }

  /// Equal apart from when it was sent.
  public func hasSameContent(as other: ListeningWatchState) -> Bool {
    var other = other
    other.sentAtMs = sentAtMs
    return self == other
  }

  /// The segment's part of the chapter. Segment titles are "<chapter> — <section>"
  /// for concept sections; review cards repeat the chapter title, so they are
  /// named after the card side.
  public static func sectionTitle(chapterTitle: String?, segmentTitle: String?, segmentKind: ListeningSegmentKind?, awaitingAnswer: Bool) -> String? {
    if awaitingAnswer { return awaitingAnswerSection }
    switch segmentKind {
    case .quizFront: return "Question"
    case .quizBack: return "Answer"
    case .speech, nil: break
    }
    guard let segmentTitle = segmentTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !segmentTitle.isEmpty else { return nil }
    if let chapterTitle, !chapterTitle.isEmpty {
      if segmentTitle == chapterTitle { return nil }
      for separator in [" — ", " – ", " - ", ": "] {
        let prefix = chapterTitle + separator
        if segmentTitle.hasPrefix(prefix) {
          let rest = segmentTitle.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
          return rest.isEmpty ? nil : rest
        }
      }
    }
    return segmentTitle
  }

  // MARK: Wire format

  public var payload: [String: Any] {
    var payload: [String: Any] = [
      ListeningWatchMessage.messageKey: Self.messageValue,
      "format": Self.format,
      "status": status.rawValue,
      "awaitingAnswer": awaitingAnswer,
      "chapterIndex": chapterIndex,
      "chapterCount": chapterCount,
      "sentAtMs": sentAtMs,
    ]
    if let programId { payload["programId"] = programId }
    if let chapterTitle { payload["chapterTitle"] = chapterTitle }
    if let sectionTitle { payload["sectionTitle"] = sectionTitle }
    if let segmentKind { payload["segmentKind"] = segmentKind.rawValue }
    return payload
  }

  public static func isEnvelope(_ payload: [String: Any]) -> Bool {
    payload[ListeningWatchMessage.messageKey] as? String == messageValue
  }

  public static func decode(_ payload: [String: Any]) throws -> ListeningWatchState {
    guard isEnvelope(payload) else { throw ListeningWatchStateError.notAState }
    let format = payload["format"] as? String ?? ""
    guard format == Self.format else { throw ListeningWatchStateError.invalidFormat(format) }
    let rawStatus = payload["status"] as? String ?? ""
    guard let status = ListeningPlaybackStatus(rawValue: rawStatus) else { throw ListeningWatchStateError.invalidStatus(rawStatus) }
    return ListeningWatchState(
      status: status,
      awaitingAnswer: payload["awaitingAnswer"] as? Bool ?? false,
      programId: nonEmpty(payload["programId"]),
      chapterIndex: integer(payload["chapterIndex"]) ?? 0,
      chapterCount: integer(payload["chapterCount"]) ?? 0,
      chapterTitle: nonEmpty(payload["chapterTitle"]),
      sectionTitle: nonEmpty(payload["sectionTitle"]),
      // An unknown kind from a newer iPhone is shown without it, not rejected.
      segmentKind: (payload["segmentKind"] as? String).flatMap(ListeningSegmentKind.init(rawValue:)),
      sentAtMs: integer(payload["sentAtMs"]).map(Int64.init) ?? 0
    )
  }

  static func milliseconds(_ date: Date) -> Int64 {
    Int64((date.timeIntervalSince1970 * 1000).rounded())
  }

  private static func nonEmpty(_ value: Any?) -> String? {
    guard let string = value as? String, !string.isEmpty else { return nil }
    return string
  }

  /// Property lists hand numbers back as NSNumber; accept any integer width.
  private static func integer(_ value: Any?) -> Int? {
    switch value {
    case let int as Int: int
    case let int64 as Int64: Int(int64)
    case let number as NSNumber: number.intValue
    default: nil
    }
  }
}

/// The iPhone's answer to a `ListeningWatchMessage` (`ListeningWatchMessage.reply`).
public struct ListeningWatchReply: Equatable, Sendable {
  public static let messageValue = "listeningCommandReply"

  public var accepted: Bool
  public var status: ListeningPlaybackStatus?
  public var awaitingAnswer: Bool
  public var error: String?

  public init(accepted: Bool, status: ListeningPlaybackStatus? = nil, awaitingAnswer: Bool = false, error: String? = nil) {
    self.accepted = accepted
    self.status = status
    self.awaitingAnswer = awaitingAnswer
    self.error = error
  }

  /// Nil when the payload is not a listening reply (an empty reply from an
  /// older iPhone build, for example).
  public static func decode(_ payload: [String: Any]) -> ListeningWatchReply? {
    guard payload[ListeningWatchMessage.messageKey] as? String == messageValue else { return nil }
    return ListeningWatchReply(
      accepted: payload["accepted"] as? Bool ?? false,
      status: (payload["status"] as? String).flatMap(ListeningPlaybackStatus.init(rawValue:)),
      awaitingAnswer: payload["awaitingAnswer"] as? Bool ?? false,
      error: payload["error"] as? String
    )
  }
}

/// iPhone side: turns every player snapshot into the Watch state to send, or
/// nil when what the Watch shows has not changed (progress ticks, rate, the
/// event count). Not thread-safe; the runtime calls it on the main actor.
public struct ListeningWatchStatePublisher: Sendable {
  public private(set) var lastSent: ListeningWatchState?

  public init() {}

  public mutating func next(for snapshot: ListeningPlayerSnapshot, at date: Date) -> ListeningWatchState? {
    let state = ListeningWatchState(snapshot: snapshot, sentAt: date)
    if let lastSent, lastSent.hasSameContent(as: state) { return nil }
    lastSent = state
    return state
  }

  /// Forget what was sent (the Watch app was reinstalled, or the session reactivated).
  public mutating func reset() {
    lastSent = nil
  }
}
