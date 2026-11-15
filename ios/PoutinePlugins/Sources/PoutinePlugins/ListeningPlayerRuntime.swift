import AVFoundation
import Foundation
import MediaPlayer
import PoutineListeningCore
import PoutineMobileCore
import PoutineSyncCore

/// The iPhone's Learn listening player (docs/learn/listening-mode-design.md,
/// slice D). Native code owns playback because the WebView is suspended
/// while the phone is locked. One per process: the Capacitor plugin, the lock
/// screen / headphones (MPRemoteCommandCenter) and the Watch
/// (`handleWatchMessage`) all drive the same `ListeningPlayerCore`.
///
/// - AVAudioSession `.playback` / `.spokenAudio` (the app has the `audio` background mode), held
///   through the process's one `AudioSessionOwner` (APP-5): audio starts only once the player
///   holds the session; a start while a recording holds it is refused (`AudioSessionBusyError`;
///   a load still loads the walk, paused); a recording that starts takes the session and the
///   player pauses; the player deactivates the session only while it holds it. The window whose
///   plugin last loaded or drove the walk holds it (playback in another window takes the player
///   over); the headphones, lock screen and Watch act for that window.
/// - Remote commands: play, pause, toggle, next / previous track (Got it /
///   Missed it during the quiz pause); the skip-interval, seek and scrub
///   commands are disabled so AirPods double / triple presses arrive as next / previous.
/// - Now Playing: chapter title, chapter elapsed / duration, rate, chapter number.
/// - Interruptions pause and resume when the system says shouldResume; a
///   route change with oldDeviceUnavailable (AirPod out) pauses.
/// - Events go to a persisted log (Application Support/PoutineListening) that JS drains.
@MainActor
public final class ListeningPlayerRuntime {
  public static let shared = ListeningPlayerRuntime()

  private static let log = PoutineNativeLogger(category: "listening")
  private static let progressEmitInterval: TimeInterval = 1

  private let core: ListeningPlayerCore
  private let driver = ListeningAudioDriver()
  private var audioBase: URL?
  private var listeners: [UUID: (ListeningPlayerSnapshot) -> Void] = [:]
  private var tickTimer: Timer?
  private var remoteTargets: [(MPRemoteCommand, Any)] = []
  private var sessionObservers: [NSObjectProtocol] = []
  private var lastEmitted: ListeningPlayerSnapshot?
  private var lastEmittedAt = Date.distantPast
  private var sessionActive = false
  #if DEBUG
    /// Graded events already handed to the web view: the UI-test probe's `graded` total never goes down when the log drains.
    private var gradedDrainedForUITesting = 0
  #endif
  /// The claimant the player holds the audio session for: the plugin (window) that last loaded
  /// or drove the walk; the runtime's own id until a window does.
  private var playbackClaimant = UUID()
  private var sessionSubscription: NativeEventFanout<AudioSessionClaim?>.Subscription?
  /// A start refused while effects applied (a recording holds the session).
  private var refusal: AudioSessionBusyError?
  private var watchStatePublisher = ListeningWatchStatePublisher()
  private static var watchStateSink: (([String: Any]) -> Void)?
  /// Whether `shared` exists yet (it is created on first use, not at app launch).
  private static var created = false

  /// The app's web root (Capacitor `appLocation`); relative audio paths resolve against it.
  public var webRoot: URL? = Bundle.main.url(forResource: "public", withExtension: nil)

  private init() {
    Self.created = true
    core = ListeningPlayerCore(eventLog: ListeningEventLog(fileURL: ListeningEventLog.defaultFileURL()))
    driver.onProgress = { [weak self] elapsedMs in
      guard let self else { return }
      self.apply(self.core.segmentProgress(elapsedMs: elapsedMs), structural: false)
    }
    driver.onSentenceStarted = { [weak self] sentence, elapsedMs in
      guard let self else { return }
      self.apply(self.core.speechSentenceStarted(index: sentence, elapsedMs: elapsedMs), structural: true)
    }
    driver.onFinished = { [weak self] in
      guard let self else { return }
      self.apply(self.core.segmentDidFinish(), structural: true)
    }
    // A recording took the session (it reconfigures it): pause.
    sessionSubscription = AudioSessionOwner.shared.events.subscribe { [weak self] claim in
      guard claim?.kind.usesMicrophone == true else { return }
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self?.audioSessionTaken() }
      }
    }
  }

  // MARK: API (plugin, Watch)

  public var snapshot: ListeningPlayerSnapshot { core.snapshot }

  /// Loads a walk for `claimant` (a window's plugin). Throws `AudioSessionBusyError` when it
  /// would play while a recording holds the session: the walk is loaded, paused.
  @discardableResult
  public func load(_ program: ListeningProgram, audioBaseUrl: String?, autoplay: Bool, resume: ListeningPosition?, claimant: UUID) throws -> ListeningPlayerSnapshot {
    driver.stop()
    adopt(claimant)
    audioBase = resolveAudioBase(audioBaseUrl)
    installRemoteCommands()
    installSessionObservers()
    startTicking()
    Self.log.info("native.listening.load", .safe([
      "chapters": .int(program.chapters.count),
      "autoplay": .bool(autoplay),
      "resume": .bool(resume != nil),
    ]))
    apply(core.load(program, resume: resume, autoplay: autoplay), structural: true)
    return try takeRefusal()
  }

  /// A player command from `claimant` (a window's plugin) or, with nil, from the headphones,
  /// lock screen or Watch. Throws `AudioSessionBusyError` when it would play while a recording
  /// holds the session (the player stays paused).
  @discardableResult
  public func command(_ command: ListeningCommand, claimant: UUID? = nil) throws -> ListeningPlayerSnapshot {
    if let claimant { adopt(claimant) }
    apply(core.handle(command), structural: true)
    return try takeRefusal()
  }

  @discardableResult
  public func setSpeed(_ rate: Double) -> ListeningPlayerSnapshot {
    apply(core.setRate(rate), structural: true)
    return core.snapshot
  }

  @discardableResult
  public func unload() -> ListeningPlayerSnapshot {
    apply(core.unload(), structural: true)
    stopTicking()
    removeRemoteCommands()
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    return core.snapshot
  }

  public func drainEvents() -> [ListeningEvent] {
    let events = core.eventLog.drain()
    #if DEBUG
      gradedDrainedForUITesting += events.filter { if case .graded = $0.payload { true } else { false } }.count
    #endif
    emit(force: true)
    return events
  }

  public func addListener(_ listener: @escaping (ListeningPlayerSnapshot) -> Void) -> UUID {
    let id = UUID()
    listeners[id] = listener
    return id
  }

  public func removeListener(_ id: UUID) {
    listeners[id] = nil
  }

  /// Sends the Watch Listening screen a `ListeningWatchState` payload now and
  /// whenever what it shows changes (not on progress ticks). The app hands
  /// the payloads to its one WCSession owner (WatchCapturePhoneBridge). Called
  /// at launch without creating the player: until a walk is loaded the Watch
  /// is told nothing is playing (clearing a state left by a killed app).
  public static func publishWatchState(to sink: @escaping ([String: Any]) -> Void) {
    watchStateSink = sink
    if created {
      shared.watchStatePublisher.reset()
      shared.publishWatchStateIfChanged(shared.core.snapshot)
    } else {
      sink(ListeningWatchState(status: .idle, sentAtMs: Int64((Date().timeIntervalSince1970 * 1000).rounded())).payload)
    }
  }

  private func publishWatchStateIfChanged(_ snapshot: ListeningPlayerSnapshot) {
    guard let sink = Self.watchStateSink, let state = watchStatePublisher.next(for: snapshot, at: Date()) else { return }
    sink(state.payload)
  }

  /// A WatchConnectivity message from the Watch. Returns nil when it is not a
  /// listening command (so the caller can try other handlers), else the reply.
  /// Called on WatchConnectivity's queue; the command runs on the main actor.
  public nonisolated static func handleWatchMessage(_ payload: [String: Any]) -> [String: Any]? {
    guard ListeningWatchMessage.isEnvelope(payload) else { return nil }
    let message: ListeningWatchMessage
    do {
      message = try ListeningWatchMessage.decode(payload)
    } catch {
      return ListeningWatchMessage.reply(accepted: false, status: nil, awaitingAnswer: false, error: error.localizedDescription)
    }
    let run: @MainActor () -> (ListeningPlaybackStatus, Bool, Bool) = {
      let runtime = ListeningPlayerRuntime.shared
      guard runtime.core.program != nil else { return (.idle, false, false) }
      // Refused while Poutine records: the player stays as it was.
      guard let snapshot = try? runtime.command(message.command) else { // best-effort: a command refused while recording stays as it was
        return (runtime.core.snapshot.status, runtime.core.snapshot.awaitingAnswer, false)
      }
      return (snapshot.status, snapshot.awaitingAnswer, true)
    }
    let (status, awaitingAnswer, accepted) = Thread.isMainThread
      ? MainActor.assumeIsolated(run)
      : DispatchQueue.main.sync { MainActor.assumeIsolated(run) }
    let error = accepted ? nil : status == .idle ? "Nothing is loaded." : "Poutine is recording."
    return ListeningWatchMessage.reply(accepted: accepted, status: status, awaitingAnswer: awaitingAnswer, error: error)
  }

  #if DEBUG
    /// One line for the DEBUG UI-test probe (`--poutine-ui-test-listening-probe`): the player's state
    /// and what the audio driver is really playing (mode, bundled file, AVPlayer clock and rate).
    public static func diagnosticsForUITesting() -> String {
      guard created else { return "Listening Test status none" }
      let runtime = shared
      let snapshot = runtime.core.snapshot
      let driver = runtime.driver.diagnosticsForUITesting
      let mode: String = switch runtime.driver.mode {
      case .idle: "idle"
      case .file: "file"
      case .systemVoice: "systemVoice"
      }
      return [
        "Listening Test status \(snapshot.status.rawValue)",
        "awaiting \(snapshot.awaitingAnswer)",
        "chapter \(snapshot.chapterIndex) of \(snapshot.chapterCount)",
        "kind \(snapshot.chapterKind?.rawValue ?? "none")",
        "segment \(snapshot.segmentKind?.rawValue ?? "none")",
        "mode \(mode)",
        "audio \(driver.file ?? "none")",
        "timeMs \(driver.timeMs)",
        "rate \(driver.rate)",
        "events \(snapshot.pendingEventCount)",
        "graded \(runtime.gradedDrainedForUITesting + runtime.core.eventLog.events.filter { if case .graded = $0.payload { true } else { false } }.count)",
        "title \(snapshot.chapterTitle ?? "")",
      ].joined(separator: " ")
    }

    /// Sends a player command as the headphones or the Watch would (DEBUG UI-test probe).
    public static func commandForUITesting(_ name: String) {
      guard created, let command = ListeningCommand(rawValue: name) else { return }
      _ = try? shared.command(command) // best-effort: a command refused while recording stays as it was
    }
  #endif

  // MARK: Effects

  private func apply(_ effects: [ListeningEffect], structural: Bool) {
    // A start refused (a recording holds the session): whether the refused audio had begun.
    var refusedStartHadBegun: Bool?
    for effect in effects {
      switch effect {
      case let .startSegment(chapterIndex, segmentIndex, sentenceIndex, offsetMs):
        guard let program = core.program,
              program.chapters.indices.contains(chapterIndex),
              program.chapters[chapterIndex].segments.indices.contains(segmentIndex) else { continue }
        guard claimPlayback() else {
          refusedStartHadBegun = false
          continue
        }
        let segment = program.chapters[chapterIndex].segments[segmentIndex]
        driver.start(segment: segment, fileURL: fileURL(for: segment), sentenceIndex: sentenceIndex, offsetMs: offsetMs)
      case .pause:
        driver.pause()
      case .resume:
        guard claimPlayback() else {
          refusedStartHadBegun = true
          continue
        }
        driver.resume()
      case .stop:
        driver.stop()
        deactivateSession()
        AudioSessionOwner.shared.release(playbackClaimant)
      case let .setRate(rate):
        driver.setRate(rate)
      }
    }
    if let refusedStartHadBegun {
      apply(core.audioSessionUnavailable(segmentStarted: refusedStartHadBegun), structural: true)
      return
    }
    if structural || !effects.isEmpty {
      updateNowPlaying()
      emit(force: false)
    } else if Date().timeIntervalSince(lastEmittedAt) >= Self.progressEmitInterval {
      emit(force: true)
    }
  }

  private func emit(force: Bool) {
    let snapshot = core.snapshot
    publishWatchStateIfChanged(snapshot)
    guard force || snapshot != lastEmitted else { return }
    lastEmitted = snapshot
    lastEmittedAt = Date()
    for listener in listeners.values {
      listener(snapshot)
    }
  }

  // MARK: Files

  private func resolveAudioBase(_ raw: String?) -> URL? {
    let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let path = trimmed.isEmpty ? "learn-audio" : trimmed
    if let url = URL(string: path), let scheme = url.scheme?.lowercased() {
      if ["file", "http", "https"].contains(scheme) { return url }
      // capacitor://localhost/learn-audio: the same path under the bundled web root.
      return webRoot?.appendingPathComponent(url.path, isDirectory: true)
    }
    return webRoot?.appendingPathComponent(path, isDirectory: true)
  }

  private func fileURL(for segment: ListeningSegment) -> URL? {
    guard let file = segment.file, !file.isEmpty, let audioBase else { return nil }
    // Bundled names are `<audioHash>.m4a`; refuse anything that walks out of the folder.
    guard !file.split(separator: "/").contains("..") else { return nil }
    return audioBase.appendingPathComponent(file)
  }

  // MARK: Audio session

  /// `claimant` (a window's plugin) now drives the player; a claim on the session moves with it.
  private func adopt(_ claimant: UUID) {
    guard claimant != playbackClaimant else { return }
    let held = AudioSessionOwner.shared.holds(playbackClaimant)
    playbackClaimant = claimant
    if held { try? AudioSessionOwner.shared.claim(claimant, kind: .playback) } // best-effort: a session a recording holds is not taken
  }

  /// Takes the process's audio session for playback (and activates it), or records why not:
  /// a recording holds it.
  private func claimPlayback() -> Bool {
    do {
      try AudioSessionOwner.shared.claim(playbackClaimant, kind: .playback)
    } catch {
      let busy = error as? AudioSessionBusyError ?? AudioSessionBusyError(heldBy: AudioSessionOwner.shared.current?.kind ?? .recording)
      refusal = busy
      Self.log.info("native.listening.session.busy", .safe(["heldBy": .string(busy.heldBy.rawValue)]))
      return false
    }
    activateSession()
    return true
  }

  private func takeRefusal() throws -> ListeningPlayerSnapshot {
    defer { refusal = nil }
    if let refusal { throw refusal }
    return core.snapshot
  }

  /// A recording took the session from the player: pause (never resumed by itself). The
  /// recorder configures and deactivates the session; the player leaves it alone.
  private func audioSessionTaken() {
    sessionActive = false
    apply(core.audioSessionUnavailable(), structural: true)
  }

  private func activateSession() {
    guard !sessionActive else { return }
    do {
      let session = AVAudioSession.sharedInstance()
      // Quick capture claims off the main actor and sets `.playAndRecord` after `claimPlayback`
      // returns. The loss handler only pauses; do not configure unless this claimant still holds.
      // Holds-check and category share the claim lock. A quick capture that takes the
      // session sets `.playAndRecord` in its own claim, and this does not overwrite it.
      let configured = try AudioSessionOwner.shared.configureWhileHeld(by: playbackClaimant) {
        try session.setCategory(.playback, mode: .spokenAudio, options: [])
      }
      guard configured else { return }
      try session.setActive(true)
      sessionActive = true
    } catch {
      Self.log.exception("native.listening.session.activate_failed", error)
    }
  }

  private func deactivateSession() {
    guard sessionActive else { return }
    sessionActive = false
    // Only while the player holds the session (or nobody does): never under a recording.
    guard AudioSessionOwner.shared.mayDeactivateSession(playbackClaimant) else { return }
    do {
      try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    } catch {
      Self.log.exception("native.listening.session.deactivate_failed", error)
    }
  }

  private func installSessionObservers() {
    guard sessionObservers.isEmpty else { return }
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    sessionObservers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
      let info = Self.interruption(note)
      MainActor.assumeIsolated {
        self?.handleInterruption(info)
      }
    })
    sessionObservers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] note in
      let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
      MainActor.assumeIsolated {
        guard reason == .oldDeviceUnavailable, let self else { return }
        Self.log.info("native.listening.route.device_lost")
        self.apply(self.core.outputDeviceLost(), structural: true)
      }
    })
    sessionObservers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        Self.log.warn("native.listening.session.media_services_reset")
        // The next play sets the category and activates the session again.
        self.sessionActive = false
        self.apply(self.core.handle(.pause), structural: true)
      }
    })
  }

  private nonisolated static func interruption(_ note: Notification) -> (began: Bool, shouldResume: Bool)? {
    guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: raw) else { return nil }
    let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init(rawValue:)) ?? []
    return (type == .began, options.contains(.shouldResume))
  }

  private func handleInterruption(_ info: (began: Bool, shouldResume: Bool)?) {
    guard let info else { return }
    Self.log.info("native.listening.interruption", .safe(["began": .bool(info.began), "shouldResume": .bool(info.shouldResume)]))
    if info.began {
      // The system deactivated our session.
      sessionActive = false
      apply(core.interruptionBegan(), structural: true)
    } else {
      apply(core.interruptionEnded(shouldResume: info.shouldResume), structural: true)
    }
  }

  // MARK: Remote commands and Now Playing

  private func installRemoteCommands() {
    guard remoteTargets.isEmpty else { return }
    let center = MPRemoteCommandCenter.shared()
    let mapping: [(MPRemoteCommand, ListeningCommand)] = [
      (center.playCommand, .play),
      (center.pauseCommand, .pause),
      (center.togglePlayPauseCommand, .togglePlayPause),
      (center.nextTrackCommand, .nextTrack),
      (center.previousTrackCommand, .previousTrack),
    ]
    for (remote, command) in mapping {
      remote.isEnabled = true
      let target = remote.addTarget { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, self.core.program != nil else { return .noActionableNowPlayingItem }
          // Refused while Poutine records.
          return (try? self.command(command)) == nil ? .commandFailed : .success // best-effort: a command refused while recording stays as it was
        }
      }
      remoteTargets.append((remote, target))
    }
    // AirPods and the lock screen fall back to ±15 s skips when these are on;
    // the walk moves by chapter instead.
    for disabled in [center.skipForwardCommand, center.skipBackwardCommand, center.seekForwardCommand, center.seekBackwardCommand, center.changePlaybackPositionCommand] {
      disabled.isEnabled = false
    }
  }

  private func removeRemoteCommands() {
    for (remote, target) in remoteTargets {
      remote.removeTarget(target)
      remote.isEnabled = false
    }
    remoteTargets = []
  }

  private func updateNowPlaying() {
    let snapshot = core.snapshot
    guard snapshot.programId != nil, snapshot.status != .idle else {
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
      return
    }
    let playing = snapshot.status == .playing && !snapshot.awaitingAnswer
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: snapshot.chapterTitle ?? "Listening",
      MPMediaItemPropertyAlbumTitle: "Poutine Learn",
      MPMediaItemPropertyPlaybackDuration: Double(snapshot.chapterDurationMs) / 1000,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: Double(min(snapshot.chapterElapsedMs, snapshot.chapterDurationMs)) / 1000,
      MPNowPlayingInfoPropertyPlaybackRate: playing ? snapshot.rate : 0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: snapshot.rate,
      MPNowPlayingInfoPropertyChapterNumber: snapshot.chapterIndex,
      MPNowPlayingInfoPropertyChapterCount: snapshot.chapterCount,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
    ]
    // The Watch / lock screen subtitle doubles as the answer hint in the quiz pause.
    info[MPMediaItemPropertyArtist] = snapshot.awaitingAnswer ? "Next: Got it · Previous: Missed it" : (snapshot.segmentTitle ?? "")
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }

  // MARK: Timers

  private func startTicking() {
    guard tickTimer == nil else { return }
    tickTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.apply(self.core.tick(), structural: false)
      }
    }
  }

  private func stopTicking() {
    tickTimer?.invalidate()
    tickTimer = nil
  }
}
