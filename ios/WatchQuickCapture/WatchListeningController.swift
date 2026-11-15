import Foundation
import PoutineListeningCore
import PoutineWatchCore
import WatchKit

/// The Watch end of Learn listening (slice E of docs/learn/listening-mode-design.md).
/// The iPhone plays the walk; the Watch shows its state and sends
/// `ListeningCommand`s. Everything rides the app's one WCSession, owned by
/// `WatchCaptureController`, which hands listening payloads here. The rules
/// (which buttons, stale states, replies) are `ListeningWatchScreenState` in
/// PoutineListeningCore.
@MainActor
final class WatchListeningController: ObservableObject {
  /// A state this old does not open the app on Listening (the iPhone app was likely killed mid-walk).
  static let autoOpenFreshness: TimeInterval = 12 * 60 * 60
  /// How long after launch / returning to the app a state may still open Listening.
  static let autoOpenWindow: TimeInterval = 5

  @Published private(set) var screen = ListeningWatchScreenState()
  /// The Listening screen is pushed on the capture screen's navigation stack.
  @Published var isShown = false
  /// DEBUG UI-test hook: commands are answered here instead of by an iPhone.
  @Published private(set) var usesTestHook = false

  private let transport: WCSessionCaptureTransport
  private var autoOpenArmedAt: Date?
  private nonisolated static let log = PoutineNativeLogger(category: "watch-listening")

  init(transport: WCSessionCaptureTransport) {
    self.transport = transport
  }

  // MARK: State from the iPhone

  /// A payload from the session. Returns false when it is not a listening state.
  @discardableResult
  func receive(_ payload: [String: Any]) -> Bool {
    guard ListeningWatchState.isEnvelope(payload) else { return false }
    guard !usesTestHook else { return true }
    do {
      screen.reduce(.stateReceived(try ListeningWatchState.decode(payload)))
      openIfArmed()
    } catch {
      Self.log.exception("native.watch.listening.state_rejected", error)
    }
    return true
  }

  /// The newest state the iPhone left in the application context (launch, session activation).
  func reloadApplicationContext() {
    receive(transport.receivedApplicationContext)
  }

  // MARK: Commands to the iPhone

  func send(_ command: ListeningCommand) {
    screen.reduce(.commandSent(command))
    WKInterfaceDevice.current().play(.click)
    if usesTestHook {
      screen.reduce(.replyReceived(Self.testReply(to: command, state: screen.player)))
      return
    }
    let message = ListeningWatchMessage(command: command)
    // sendMessage wakes the iPhone app in the background; the reply carries the player's state.
    transport.sendMessage(message.payload, replyHandler: { [weak self] reply in
      let decoded = ListeningWatchReply.decode(reply)
      Task { @MainActor in
        if let decoded {
          self?.screen.reduce(.replyReceived(decoded))
        } else {
          self?.screen.reduce(.sendFailed("Update Poutine on your iPhone."))
        }
      }
    }, errorHandler: { [weak self] error in
      Self.log.exception("native.watch.listening.command_failed", error)
      Task { @MainActor in self?.screen.reduce(.sendFailed("")) }
    })
  }

  /// Play / pause (the big button and double tap).
  func playPause() {
    send(screen.playPauseCommand)
  }

  // MARK: Navigation

  /// Launch, or back from the background: a walk in progress opens Listening.
  func armAutoOpen() {
    autoOpenArmedAt = Date()
    openIfArmed()
  }

  /// A capture took over (Record / Type link, recording started): stay on capture.
  func disarmAutoOpen() {
    autoOpenArmedAt = nil
  }

  /// The Listening complication / link: show the screen, and resume the walk.
  func open(resume: Bool) {
    disarmAutoOpen()
    isShown = true
    if resume { send(.play) }
  }

  /// A capture link: back to the Record screen.
  func close() {
    disarmAutoOpen()
    isShown = false
  }

  private func openIfArmed() {
    guard let armedAt = autoOpenArmedAt else { return }
    guard Date().timeIntervalSince(armedAt) <= Self.autoOpenWindow else {
      autoOpenArmedAt = nil
      return
    }
    guard screen.isWalkActive, let player = screen.player else { return }
    let sentAt = Date(timeIntervalSince1970: TimeInterval(player.sentAtMs) / 1000)
    guard usesTestHook || Date().timeIntervalSince(sentAt) <= Self.autoOpenFreshness else { return }
    autoOpenArmedAt = nil
    isShown = true
  }

  // MARK: UI-test hook

  #if DEBUG
  /// `-PoutineWatchListeningFixture playing|quiz`: a walk as if the iPhone sent it,
  /// with commands answered locally and the last one shown (simctl can't pair a phone).
  func handleDebugLaunchArguments(_ arguments: [String] = ProcessInfo.processInfo.arguments) {
    guard let index = arguments.firstIndex(of: "-PoutineWatchListeningFixture"), index + 1 < arguments.count else { return }
    usesTestHook = true
    let now = Int64(Date().timeIntervalSince1970 * 1000)
    let state = switch arguments[index + 1] {
    case "quiz":
      ListeningWatchState(
        status: .playing, awaitingAnswer: true, programId: "fixture_walk", chapterIndex: 1, chapterCount: 2,
        chapterTitle: "Review: Softmax", sectionTitle: ListeningWatchState.awaitingAnswerSection, segmentKind: .quizFront, sentAtMs: now
      )
    default:
      ListeningWatchState(
        status: .playing, programId: "fixture_walk", chapterIndex: 0, chapterCount: 2,
        chapterTitle: "Softmax", sectionTitle: "How it works", segmentKind: .speech, sentAtMs: now
      )
    }
    screen = ListeningWatchScreenState(player: state)
    armAutoOpen()
  }
  #endif

  /// What the iPhone player would answer (UI-test hook only).
  static func testReply(to command: ListeningCommand, state: ListeningWatchState?) -> ListeningWatchReply {
    guard let state, state.programId != nil else { return ListeningWatchReply(accepted: false, status: .idle, error: "Nothing is loaded.") }
    let effective = state.awaitingAnswer ? command.duringQuiz : command
    switch effective {
    case .play, .repeatSentence, .gotIt, .missedIt: return ListeningWatchReply(accepted: true, status: .playing, awaitingAnswer: false)
    case .pause: return ListeningWatchReply(accepted: true, status: .paused, awaitingAnswer: state.awaitingAnswer)
    case .togglePlayPause:
      return ListeningWatchReply(accepted: true, status: state.status == .playing ? .paused : .playing, awaitingAnswer: state.awaitingAnswer && state.status == .playing)
    case .nextTrack, .previousTrack, .didntGetIt, .addToQueue:
      return ListeningWatchReply(accepted: true, status: state.status, awaitingAnswer: state.awaitingAnswer)
    }
  }
}
