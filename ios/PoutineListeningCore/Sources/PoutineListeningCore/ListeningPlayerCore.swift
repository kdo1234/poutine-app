import Foundation

/// What the audio layer must do after the core handles an input. The core
/// never touches AVFoundation; the plugin applies these in order.
public enum ListeningEffect: Equatable, Sendable {
  /// Load segment (chapter, segment) and play it from `offsetMs` (bundled file)
  /// or from sentence `sentenceIndex` (system voice; `offsetMs` is that
  /// sentence's start, so elapsed time keeps counting from there).
  case startSegment(chapterIndex: Int, segmentIndex: Int, sentenceIndex: Int, offsetMs: Int)
  case pause
  case resume
  /// The walk is over (or unloaded): stop and release the audio.
  case stop
  case setRate(Double)
}

public enum ListeningPlaybackStatus: String, Codable, Equatable, Sendable {
  case idle
  case playing
  case paused
  case finished
}

/// The player state the JS screen, Now Playing and the Watch read.
public struct ListeningPlayerSnapshot: Codable, Equatable, Sendable {
  public var status: ListeningPlaybackStatus
  /// The quiz pause after a card's front: nothing advances until Got it / Missed it.
  public var awaitingAnswer: Bool
  public var programId: String?
  public var chapterIndex: Int
  public var chapterCount: Int
  public var segmentIndex: Int
  public var sentenceIndex: Int
  public var segmentElapsedMs: Int
  public var chapterElapsedMs: Int
  public var chapterDurationMs: Int
  public var chapterTitle: String?
  public var chapterKind: ListeningChapterKind?
  public var segmentTitle: String?
  public var segmentKind: ListeningSegmentKind?
  public var cardId: String?
  public var usesSystemVoice: Bool
  public var rate: Double
  public var pendingEventCount: Int
}

/// The Learn listening player's playback state machine (slice D of
/// docs/learn/listening-mode-design.md). Pure: time comes from `now`, audio
/// is driven through returned `ListeningEffect`s, and the audio layer reports
/// back with `segmentProgress`, `speechSentenceStarted` and `segmentDidFinish`.
///
/// Behaviour:
/// - After a `quizFront` finishes, it waits for an answer; nothing advances
///   until one comes. During that wait nextTrack = Got it and previousTrack =
///   Missed it (`ListeningCommand.duringQuiz`). No answer for 60 s pauses;
///   pressing play then replays the question.
/// - Got it / Missed it (also accepted while the front is still being read)
///   record a `graded` event for the card and play its `quizBack`.
/// - nextTrack moves to the next chapter; previousTrack restarts the current
///   chapter when more than 3 s in, else goes to the previous one.
/// - repeatSentence replays the current sentence from its offset.
/// - Finishing a concept chapter (playing to its end, not skipping) records
///   `conceptCompleted`; position changes record throttled `position` events.
///
/// Not thread-safe: the plugin calls it from the main actor.
public final class ListeningPlayerCore {
  public static let quizAnswerTimeout: TimeInterval = 60
  public static let restartChapterThresholdMs = 3000
  public static let positionEventInterval: TimeInterval = 5
  public static let rateRange: ClosedRange<Double> = 0.5 ... 3.0

  public let eventLog: ListeningEventLog
  private let now: () -> Date
  private let makeEventId: () -> String

  public private(set) var program: ListeningProgram?
  public private(set) var status: ListeningPlaybackStatus = .idle
  public private(set) var awaitingAnswer = false
  public private(set) var chapterIndex = 0
  public private(set) var segmentIndex = 0
  public private(set) var sentenceIndex = 0
  public private(set) var segmentElapsedMs = 0
  public private(set) var rate = 1.0

  /// Played time of the earlier segments in the current chapter.
  private var chapterElapsedBeforeSegmentMs = 0
  /// Whether the audio layer has the current segment loaded (so play = resume).
  private var segmentPrimed = false
  private var quizWaitStartedAt: Date?
  private var pausedByInterruption = false
  /// System-voice segments: sentence starts as the synthesizer reports them.
  private var spokenSentenceOffsetsMs: [Int: Int] = [:]
  private var lastRecordedPosition: ListeningPosition?
  private var lastPositionEventAt: Date?

  public init(
    eventLog: ListeningEventLog,
    now: @escaping () -> Date = Date.init,
    makeEventId: @escaping () -> String = { "lev_\(UUID().uuidString.lowercased())" }
  ) {
    self.eventLog = eventLog
    self.now = now
    self.makeEventId = makeEventId
  }

  // MARK: Reading state

  public var currentChapter: ListeningChapter? {
    guard let program, program.chapters.indices.contains(chapterIndex) else { return nil }
    return program.chapters[chapterIndex]
  }

  public var currentSegment: ListeningSegment? {
    guard let chapter = currentChapter, chapter.segments.indices.contains(segmentIndex) else { return nil }
    return chapter.segments[segmentIndex]
  }

  public var position: ListeningPosition? {
    guard let program else { return nil }
    return ListeningPosition(programId: program.id, chapterIndex: chapterIndex, segmentIndex: segmentIndex, sentenceIndex: sentenceIndex)
  }

  public var chapterElapsedMs: Int { chapterElapsedBeforeSegmentMs + segmentElapsedMs }

  public var snapshot: ListeningPlayerSnapshot {
    let chapter = currentChapter
    let segment = currentSegment
    return ListeningPlayerSnapshot(
      status: status,
      awaitingAnswer: awaitingAnswer,
      programId: program?.id,
      chapterIndex: chapterIndex,
      chapterCount: program?.chapters.count ?? 0,
      segmentIndex: segmentIndex,
      sentenceIndex: sentenceIndex,
      segmentElapsedMs: segmentElapsedMs,
      chapterElapsedMs: chapterElapsedMs,
      chapterDurationMs: chapter?.estimatedDurationMs ?? 0,
      chapterTitle: chapter?.title,
      chapterKind: chapter?.kind,
      segmentTitle: segment?.title,
      segmentKind: segment?.kind,
      cardId: segment?.cardId,
      usesSystemVoice: segment?.usesSystemVoice ?? false,
      rate: rate,
      pendingEventCount: eventLog.count
    )
  }

  /// Start of `sentence` in the current segment: the rendered offset, or where
  /// the system voice started it (0 when not reached yet).
  public func offsetMs(ofSentence sentence: Int) -> Int {
    guard let segment = currentSegment else { return 0 }
    if segment.usesSystemVoice { return spokenSentenceOffsetsMs[sentence] ?? 0 }
    guard segment.sentenceOffsetsMs.indices.contains(sentence) else { return 0 }
    return segment.sentenceOffsetsMs[sentence]
  }

  // MARK: Loading

  /// Loads a walk. `resume` (same program id, valid indices) starts at that
  /// sentence; otherwise at the beginning. With `autoplay` it starts playing.
  @discardableResult
  public func load(_ program: ListeningProgram, resume: ListeningPosition? = nil, autoplay: Bool = true) -> [ListeningEffect] {
    self.program = program
    status = .paused
    awaitingAnswer = false
    quizWaitStartedAt = nil
    pausedByInterruption = false
    lastRecordedPosition = nil
    lastPositionEventAt = nil
    var start = (chapter: 0, segment: 0, sentence: 0)
    if let resume, resume.programId == program.id, program.chapters.indices.contains(resume.chapterIndex),
       program.chapters[resume.chapterIndex].segments.indices.contains(resume.segmentIndex)
    {
      start = (resume.chapterIndex, resume.segmentIndex, max(0, resume.sentenceIndex))
    }
    spokenSentenceOffsetsMs = [:]
    moveTo(chapter: start.chapter, segment: start.segment)
    // Skip leading empty chapters.
    if currentSegment == nil, let next = nextPlayableChapter(after: chapterIndex) {
      moveTo(chapter: next, segment: 0)
    }
    if let chapter = currentChapter {
      chapterElapsedBeforeSegmentMs = chapter.segments.prefix(segmentIndex).reduce(0) { $0 + $1.estimatedDurationMs }
    }
    if let segment = currentSegment, segment.sentences.indices.contains(start.sentence) {
      sentenceIndex = start.sentence
      segmentElapsedMs = segment.usesSystemVoice ? 0 : (segment.sentenceOffsetsMs.indices.contains(start.sentence) ? segment.sentenceOffsetsMs[start.sentence] : 0)
    }
    notePositionChanged(force: true)
    var effects: [ListeningEffect] = [.setRate(rate)]
    if autoplay { effects += play() }
    return effects
  }

  /// Unloads the walk (flushing the position) and stops the audio.
  @discardableResult
  public func unload() -> [ListeningEffect] {
    guard program != nil else { return [] }
    flushPosition()
    program = nil
    status = .idle
    awaitingAnswer = false
    segmentPrimed = false
    quizWaitStartedAt = nil
    return [.stop]
  }

  // MARK: Commands

  @discardableResult
  public func handle(_ command: ListeningCommand) -> [ListeningEffect] {
    guard program != nil else { return [] }
    let effective = awaitingAnswer ? command.duringQuiz : command
    switch effective {
    case .play: return play()
    case .pause: return pause()
    case .togglePlayPause: return status == .playing ? pause() : play()
    case .nextTrack: return nextChapter()
    case .previousTrack: return previousChapter()
    case .repeatSentence: return repeatSentence()
    case .gotIt: return answer(.gotIt)
    case .missedIt: return answer(.missedIt)
    case .didntGetIt:
      if let chapter = currentChapter { record(.didntGetIt(conceptSlug: chapter.conceptSlug)) }
      return []
    case .addToQueue:
      if let chapter = currentChapter { record(.addedToQueue(conceptSlug: chapter.conceptSlug)) }
      return []
    }
  }

  @discardableResult
  public func setRate(_ requested: Double) -> [ListeningEffect] {
    guard requested.isFinite else { return [] }
    rate = min(max(requested, Self.rateRange.lowerBound), Self.rateRange.upperBound)
    return [.setRate(rate)]
  }

  // MARK: Audio callbacks

  /// Playback position within the current segment (bundled files: from the
  /// player clock; system voice: from the speech clock).
  @discardableResult
  public func segmentProgress(elapsedMs: Int) -> [ListeningEffect] {
    guard let segment = currentSegment, !awaitingAnswer else { return [] }
    segmentElapsedMs = max(0, elapsedMs)
    if !segment.usesSystemVoice {
      let reached = segment.sentenceOffsetsMs.lastIndex { $0 <= segmentElapsedMs } ?? 0
      if reached != sentenceIndex {
        sentenceIndex = reached
        notePositionChanged()
      }
    }
    return []
  }

  /// System voice: sentence `index` of the current segment started at `elapsedMs`.
  @discardableResult
  public func speechSentenceStarted(index: Int, elapsedMs: Int) -> [ListeningEffect] {
    guard let segment = currentSegment, segment.sentences.indices.contains(index), !awaitingAnswer else { return [] }
    spokenSentenceOffsetsMs[index] = max(0, elapsedMs)
    segmentElapsedMs = max(0, elapsedMs)
    if index != sentenceIndex {
      sentenceIndex = index
      notePositionChanged()
    }
    return []
  }

  /// The current segment played to its end.
  @discardableResult
  public func segmentDidFinish() -> [ListeningEffect] {
    guard let segment = currentSegment, !awaitingAnswer, status != .finished else { return [] }
    if segment.kind == .quizFront {
      awaitingAnswer = true
      segmentPrimed = false
      sentenceIndex = max(0, segment.sentences.count - 1)
      segmentElapsedMs = max(segmentElapsedMs, segment.durationMs)
      quizWaitStartedAt = status == .playing ? now() : nil
      notePositionChanged()
      return []
    }
    return advanceSegment(completingChapter: true)
  }

  /// Timers: the 60 s quiz-answer timeout and the throttled position event.
  /// Call about once a second while a walk is loaded.
  @discardableResult
  public func tick() -> [ListeningEffect] {
    var effects: [ListeningEffect] = []
    if awaitingAnswer, status == .playing, let started = quizWaitStartedAt, now().timeIntervalSince(started) >= Self.quizAnswerTimeout {
      effects += pause()
    }
    if let position, position != lastRecordedPosition, let last = lastPositionEventAt, now().timeIntervalSince(last) >= Self.positionEventInterval {
      flushPosition()
    }
    return effects
  }

  /// Audio session interruption began (call, Siri, another app): pause.
  @discardableResult
  public func interruptionBegan() -> [ListeningEffect] {
    guard status == .playing else { return [] }
    let effects = pause()
    pausedByInterruption = true
    return effects
  }

  /// Interruption ended: resume only when it paused us and the system says so.
  @discardableResult
  public func interruptionEnded(shouldResume: Bool) -> [ListeningEffect] {
    let wasPausedByUs = pausedByInterruption
    pausedByInterruption = false
    guard wasPausedByUs, shouldResume, status == .paused else { return [] }
    return play()
  }

  /// The output route went away (AirPod removed, headphones unplugged): pause, never auto-resume.
  @discardableResult
  public func outputDeviceLost() -> [ListeningEffect] {
    pausedByInterruption = false
    return pause()
  }

  /// The audio session is not the player's (APP-5, `AudioSessionOwner`): a recording took it, or
  /// a start was refused because a recording holds it. Pause, never auto-resume.
  /// `segmentStarted` is false when the refused effect was the segment's start, so the next
  /// play starts the segment again instead of resuming audio that never began.
  @discardableResult
  public func audioSessionUnavailable(segmentStarted: Bool = true) -> [ListeningEffect] {
    pausedByInterruption = false
    if !segmentStarted { segmentPrimed = false }
    return pause()
  }

  // MARK: Transitions

  private func play() -> [ListeningEffect] {
    guard program != nil, status == .paused else { return [] }
    pausedByInterruption = false
    status = .playing
    if awaitingAnswer {
      // Back from the quiz timeout (or a pause during the wait): ask the question again.
      awaitingAnswer = false
      quizWaitStartedAt = nil
      return startCurrentSegment(sentence: 0)
    }
    if segmentPrimed { return [.resume] }
    return startCurrentSegment(sentence: sentenceIndex, offsetMs: segmentElapsedMs)
  }

  private func pause() -> [ListeningEffect] {
    guard status == .playing else { return [] }
    status = .paused
    quizWaitStartedAt = nil
    flushPosition()
    return [.pause]
  }

  private func nextChapter() -> [ListeningEffect] {
    guard let next = nextPlayableChapter(after: chapterIndex) else { return finish() }
    moveTo(chapter: next, segment: 0)
    notePositionChanged()
    return status == .playing ? startCurrentSegment(sentence: 0) : []
  }

  private func previousChapter() -> [ListeningEffect] {
    // After the walk ended, previous goes back into it (paused).
    if status == .finished { status = .paused }
    var target = chapterIndex
    if chapterElapsedMs <= Self.restartChapterThresholdMs, let previous = previousPlayableChapter(before: chapterIndex) {
      target = previous
    }
    moveTo(chapter: target, segment: 0)
    notePositionChanged()
    return status == .playing ? startCurrentSegment(sentence: 0) : []
  }

  private func repeatSentence() -> [ListeningEffect] {
    guard let segment = currentSegment else { return [] }
    if awaitingAnswer {
      // The question has been read: repeat its last sentence.
      awaitingAnswer = false
      quizWaitStartedAt = nil
      sentenceIndex = max(0, segment.sentences.count - 1)
    }
    status = .playing
    pausedByInterruption = false
    return startCurrentSegment(sentence: sentenceIndex)
  }

  private func answer(_ grade: ListeningGrade) -> [ListeningEffect] {
    guard let segment = currentSegment, segment.kind == .quizFront, let cardId = segment.cardId else { return [] }
    record(.graded(cardId: cardId, result: grade))
    awaitingAnswer = false
    quizWaitStartedAt = nil
    status = .playing
    pausedByInterruption = false
    return advanceSegment(completingChapter: true)
  }

  /// Moves past the current segment: the next segment of the chapter, or the
  /// next chapter (recording `conceptCompleted` when a concept chapter ends).
  private func advanceSegment(completingChapter: Bool) -> [ListeningEffect] {
    guard let chapter = currentChapter, let segment = currentSegment else { return [] }
    let played = max(segment.durationMs, segmentElapsedMs)
    if segmentIndex + 1 < chapter.segments.count {
      let before = chapterElapsedBeforeSegmentMs + played
      moveTo(chapter: chapterIndex, segment: segmentIndex + 1)
      chapterElapsedBeforeSegmentMs = before
      notePositionChanged()
      return status == .playing ? startCurrentSegment(sentence: 0) : []
    }
    if completingChapter, chapter.kind == .concept {
      record(.conceptCompleted(conceptSlug: chapter.conceptSlug))
    }
    return nextChapter()
  }

  private func finish() -> [ListeningEffect] {
    flushPosition()
    status = .finished
    awaitingAnswer = false
    quizWaitStartedAt = nil
    segmentPrimed = false
    return [.stop]
  }

  private func startCurrentSegment(sentence: Int, offsetMs explicitOffset: Int? = nil) -> [ListeningEffect] {
    guard let segment = currentSegment else { return [] }
    let sentence = segment.sentences.indices.contains(sentence) ? sentence : 0
    let offset = explicitOffset ?? offsetMs(ofSentence: sentence)
    sentenceIndex = sentence
    segmentElapsedMs = offset
    segmentPrimed = true
    return [.startSegment(chapterIndex: chapterIndex, segmentIndex: segmentIndex, sentenceIndex: sentence, offsetMs: offset)]
  }

  private func moveTo(chapter: Int, segment: Int) {
    if chapter != chapterIndex || segment != segmentIndex { spokenSentenceOffsetsMs = [:] }
    if chapter != chapterIndex || segment == 0 { chapterElapsedBeforeSegmentMs = 0 }
    chapterIndex = chapter
    segmentIndex = segment
    sentenceIndex = 0
    segmentElapsedMs = 0
    awaitingAnswer = false
    quizWaitStartedAt = nil
    segmentPrimed = false
  }

  private func nextPlayableChapter(after index: Int) -> Int? {
    guard let program else { return nil }
    return program.chapters.indices.first { $0 > index && !program.chapters[$0].segments.isEmpty }
  }

  private func previousPlayableChapter(before index: Int) -> Int? {
    guard let program else { return nil }
    return program.chapters.indices.last { $0 < index && !program.chapters[$0].segments.isEmpty }
  }

  // MARK: Events

  private func record(_ payload: ListeningEvent.Payload) {
    eventLog.append(ListeningEvent(id: makeEventId(), at: ListeningEvent.timestamp(now()), payload: payload))
  }

  /// Records a `position` event now when forced or when the throttle allows;
  /// otherwise `tick` (or the next pause) records it.
  private func notePositionChanged(force: Bool = false) {
    guard let position, position != lastRecordedPosition else { return }
    if force || lastPositionEventAt.map({ now().timeIntervalSince($0) >= Self.positionEventInterval }) ?? true {
      recordPosition(position)
    }
  }

  private func flushPosition() {
    guard let position, position != lastRecordedPosition else { return }
    recordPosition(position)
  }

  private func recordPosition(_ position: ListeningPosition) {
    record(.position(position))
    lastRecordedPosition = position
    lastPositionEventAt = now()
  }
}
