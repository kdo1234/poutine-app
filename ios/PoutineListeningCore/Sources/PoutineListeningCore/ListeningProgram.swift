import Foundation

// Swift mirror of src/learn/listening/types.ts. The JSON a TypeScript walk
// builder hands to `ListeningPlayer.load` decodes into these; the decoding
// test reads src/learn/listening/__fixtures__/sampleProgram.json itself so the
// two sides cannot drift.

public enum ListeningSegmentKind: String, Codable, Equatable, Sendable, CaseIterable {
  case speech
  case quizFront
  case quizBack
}

/// One playable step of a walk.
public struct ListeningSegment: Codable, Equatable, Sendable {
  public var unitId: String
  public var kind: ListeningSegmentKind
  public var conceptSlug: String
  /// Shown on the lock screen / Now Playing.
  public var title: String
  /// Bundled file relative to `learn-audio`, or nil: speak `sentences` with the system voice.
  public var file: String?
  public var sentences: [String]
  public var sentenceOffsetsMs: [Int]
  public var durationMs: Int
  /// Vault card id for quiz segments (graded on Got it / Missed it).
  public var cardId: String?

  public init(
    unitId: String,
    kind: ListeningSegmentKind,
    conceptSlug: String,
    title: String,
    file: String?,
    sentences: [String],
    sentenceOffsetsMs: [Int],
    durationMs: Int,
    cardId: String? = nil
  ) {
    self.unitId = unitId
    self.kind = kind
    self.conceptSlug = conceptSlug
    self.title = title
    self.file = file
    self.sentences = sentences
    self.sentenceOffsetsMs = sentenceOffsetsMs
    self.durationMs = durationMs
    self.cardId = cardId
  }

  private enum CodingKeys: String, CodingKey {
    case unitId, kind, conceptSlug, title, file, sentences, sentenceOffsetsMs, durationMs, cardId
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    unitId = try container.decode(String.self, forKey: .unitId)
    kind = try container.decode(ListeningSegmentKind.self, forKey: .kind)
    conceptSlug = try container.decode(String.self, forKey: .conceptSlug)
    title = try container.decode(String.self, forKey: .title)
    file = try container.decodeIfPresent(String.self, forKey: .file)
    sentences = try container.decode([String].self, forKey: .sentences)
    sentenceOffsetsMs = try container.decode([JSONMilliseconds].self, forKey: .sentenceOffsetsMs).map(\.value)
    durationMs = try container.decode(JSONMilliseconds.self, forKey: .durationMs).value
    cardId = try container.decodeIfPresent(String.self, forKey: .cardId)
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(unitId, forKey: .unitId)
    try container.encode(kind, forKey: .kind)
    try container.encode(conceptSlug, forKey: .conceptSlug)
    try container.encode(title, forKey: .title)
    // `file` is `string | null` in the contract: always present.
    if let file { try container.encode(file, forKey: .file) } else { try container.encodeNil(forKey: .file) }
    try container.encode(sentences, forKey: .sentences)
    try container.encode(sentenceOffsetsMs, forKey: .sentenceOffsetsMs)
    try container.encode(durationMs, forKey: .durationMs)
    try container.encodeIfPresent(cardId, forKey: .cardId)
  }

  /// True when the segment has no bundled file and is read by the system voice.
  public var usesSystemVoice: Bool { file == nil }

  /// The rendered duration, or an estimate (≈ 150 words a minute) for a system-voice segment.
  public var estimatedDurationMs: Int {
    if durationMs > 0 { return durationMs }
    let words = sentences.reduce(0) { $0 + $1.split(whereSeparator: \.isWhitespace).count }
    return max(1000, words * 400)
  }
}

public enum ListeningChapterKind: String, Codable, Equatable, Sendable {
  case concept
  case review
}

public struct ListeningChapter: Codable, Equatable, Sendable {
  public var id: String
  public var kind: ListeningChapterKind
  public var conceptSlug: String
  public var title: String
  public var segments: [ListeningSegment]

  public init(id: String, kind: ListeningChapterKind, conceptSlug: String, title: String, segments: [ListeningSegment]) {
    self.id = id
    self.kind = kind
    self.conceptSlug = conceptSlug
    self.title = title
    self.segments = segments
  }

  public var estimatedDurationMs: Int { segments.reduce(0) { $0 + $1.estimatedDurationMs } }
}

public enum ListeningProgramError: Error, Equatable, LocalizedError {
  case unsupportedFormat(String)
  case empty

  public var errorDescription: String? {
    switch self {
    case .unsupportedFormat(let format): "Unsupported listening program format: \(format)"
    case .empty: "The listening program has nothing to play."
    }
  }
}

/// A walk handed to a player. Chapters are concepts or review cards, in play order.
public struct ListeningProgram: Codable, Equatable, Sendable {
  public static let format = "poutine.listening_program.v1"

  public var format: String
  public var id: String
  public var createdAt: String
  public var chapters: [ListeningChapter]

  public init(id: String, createdAt: String, chapters: [ListeningChapter]) {
    format = Self.format
    self.id = id
    self.createdAt = createdAt
    self.chapters = chapters
  }

  /// Decodes and checks a program (format and something to play).
  public static func decode(_ data: Data) throws -> ListeningProgram {
    let program = try JSONDecoder().decode(ListeningProgram.self, from: data)
    guard program.format == Self.format else { throw ListeningProgramError.unsupportedFormat(program.format) }
    guard program.chapters.contains(where: { !$0.segments.isEmpty }) else { throw ListeningProgramError.empty }
    return program
  }
}

/// Where a player is, for resume.
public struct ListeningPosition: Codable, Equatable, Sendable {
  public var programId: String
  public var chapterIndex: Int
  public var segmentIndex: Int
  public var sentenceIndex: Int

  public init(programId: String, chapterIndex: Int, segmentIndex: Int, sentenceIndex: Int) {
    self.programId = programId
    self.chapterIndex = chapterIndex
    self.segmentIndex = segmentIndex
    self.sentenceIndex = sentenceIndex
  }
}

/// Player commands (on-screen buttons, headphones, Watch).
public enum ListeningCommand: String, Codable, Equatable, Sendable, CaseIterable {
  case play
  case pause
  case togglePlayPause
  case nextTrack
  case previousTrack
  case repeatSentence
  case gotIt
  case missedIt
  case didntGetIt
  case addToQueue

  /// During a quiz pause, nextTrack = Got it and previousTrack = Missed it (`commandDuringQuiz` in types.ts).
  public var duringQuiz: ListeningCommand {
    switch self {
    case .nextTrack: .gotIt
    case .previousTrack: .missedIt
    default: self
    }
  }
}

/// A JSON number of milliseconds; tolerates a fractional value by rounding.
private struct JSONMilliseconds: Decodable {
  let value: Int

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    do {
      value = try container.decode(Int.self)
    } catch {
      // A fractional JSON number is not a Swift Int. The Double decode still throws when it is not a number.
      value = Int(try container.decode(Double.self).rounded())
    }
  }
}
