import Foundation

/// Inputs to the Watch Listening screen's state.
public enum ListeningWatchAction: Equatable, Sendable {
  /// A state from the iPhone (application context or live message).
  case stateReceived(ListeningWatchState)
  /// A button (or double tap, or the complication) sent a command.
  case commandSent(ListeningCommand)
  /// The iPhone answered the command.
  case replyReceived(ListeningWatchReply)
  /// The command did not reach the iPhone.
  case sendFailed(String)
}

/// The Watch Listening screen's state (slice E of
/// docs/learn/listening-mode-design.md): the iPhone player's latest state,
/// the command waiting for its reply, and a short message for the user. Pure,
/// so the Watch app's controller only moves WatchConnectivity payloads in and
/// out and `swift test` covers the rules.
public struct ListeningWatchScreenState: Equatable, Sendable {
  public static let nothingLoadedMessage = "Start a walk in Learn on your iPhone."
  public static let unreachableMessage = "Can't reach your iPhone."

  public var player: ListeningWatchState?
  /// Sent, waiting for the iPhone's reply.
  public var pendingCommand: ListeningCommand?
  /// The newest command sent (the UI test hook shows it).
  public var lastSentCommand: ListeningCommand?
  public var message: String?

  public init(player: ListeningWatchState? = nil) {
    self.player = player
  }

  public mutating func reduce(_ action: ListeningWatchAction) {
    switch action {
    case .stateReceived(let state):
      // The application context and a live message can arrive out of order.
      if let player, state.sentAtMs < player.sentAtMs { return }
      player = state
      if state.isWalkActive, message == Self.nothingLoadedMessage { message = nil }

    case .commandSent(let command):
      pendingCommand = command
      lastSentCommand = command
      message = nil

    case .replyReceived(let reply):
      pendingCommand = nil
      if let status = reply.status, var player {
        player.status = status
        player.awaitingAnswer = reply.awaitingAnswer
        if status == .idle { player.programId = nil }
        if !player.awaitingAnswer, player.sectionTitle == ListeningWatchState.awaitingAnswerSection { player.sectionTitle = nil }
        self.player = player
      }
      if !reply.accepted {
        // The iPhone answers `idle` when no walk is loaded.
        message = reply.status == .idle ? Self.nothingLoadedMessage : (reply.error ?? Self.unreachableMessage)
      }

    case .sendFailed(let error):
      pendingCommand = nil
      message = error.isEmpty ? Self.unreachableMessage : error
    }
  }

  // MARK: What the screen shows

  public var isWalkActive: Bool { player?.isWalkActive ?? false }
  public var isPlaying: Bool { player?.status == .playing }
  /// Got it / Missed it: only during the quiz pause.
  public var showsQuizAnswers: Bool { isWalkActive && player?.awaitingAnswer == true }

  public var title: String {
    guard let player, player.programId != nil else { return "Listening" }
    if player.status == .finished { return "Walk finished" }
    return player.chapterTitle ?? "Listening"
  }

  public var subtitle: String? {
    guard let player, player.isWalkActive else {
      return player?.status == .finished ? nil : Self.nothingLoadedMessage
    }
    return player.sectionTitle
  }

  /// "2 of 7" for the current chapter, when known.
  public var progressLabel: String? {
    guard let player, player.isWalkActive, player.chapterCount > 0 else { return nil }
    return "\(min(player.chapterIndex + 1, player.chapterCount)) of \(player.chapterCount)"
  }

  /// The big buttons, top to bottom (play / pause is separate).
  public var actionButtons: [ListeningCommand] {
    guard isWalkActive else { return [] }
    // Quiz answers first in the quiz pause; the rest stay reachable below.
    if showsQuizAnswers { return [.gotIt, .missedIt, .repeatSentence, .didntGetIt, .addToQueue] }
    return [.repeatSentence, .didntGetIt, .addToQueue]
  }

  /// Play / pause needs a walk that is playing or paused (a finished walk does not restart from the Watch).
  public var canPlayPause: Bool { isWalkActive }

  /// What the play / pause button (and double tap) sends: explicit, so a
  /// stale state can't turn a press into the opposite of what it shows.
  public var playPauseCommand: ListeningCommand { isPlaying ? .pause : .play }
}

/// The links the Listening complication (and anything else) opens the Watch app with.
public enum ListeningWatchDeepLink {
  public enum Action: String, Sendable {
    /// Show the Listening screen.
    case open
    /// Show the Listening screen and resume the walk.
    case resume
  }

  public static let scheme = "poutine-watch"
  public static let host = "listen"

  public static func url(for action: Action) -> URL {
    var components = URLComponents()
    components.scheme = scheme
    components.host = host
    components.path = "/\(action.rawValue)"
    return components.url ?? URL(fileURLWithPath: "/")
  }

  public static var open: URL { url(for: .open) }
  public static var resume: URL { url(for: .resume) }

  public static func action(for url: URL) -> Action? {
    guard url.scheme == scheme, url.host == host else { return nil }
    return Action(rawValue: url.lastPathComponent)
  }
}

public extension ListeningCommand {
  /// The Watch button label.
  var watchLabel: String {
    switch self {
    case .play: "Play"
    case .pause: "Pause"
    case .togglePlayPause: "Play/Pause"
    case .nextTrack: "Next"
    case .previousTrack: "Previous"
    case .repeatSentence: "Repeat"
    case .gotIt: "Got it"
    case .missedIt: "Missed it"
    case .didntGetIt: "Didn't get it"
    case .addToQueue: "Add to queue"
    }
  }

  /// SF Symbol for the Watch button.
  var watchSystemImage: String {
    switch self {
    case .play: "play.fill"
    case .pause: "pause.fill"
    case .togglePlayPause: "playpause.fill"
    case .nextTrack: "forward.end.fill"
    case .previousTrack: "backward.end.fill"
    case .repeatSentence: "arrow.counterclockwise"
    case .gotIt: "checkmark.circle.fill"
    case .missedIt: "xmark.circle.fill"
    case .didntGetIt: "questionmark.circle"
    case .addToQueue: "text.badge.plus"
    }
  }

  /// Accessibility identifier of the Watch button (UI tests).
  var watchAccessibilityIdentifier: String { "watchListening.\(rawValue)" }
}
