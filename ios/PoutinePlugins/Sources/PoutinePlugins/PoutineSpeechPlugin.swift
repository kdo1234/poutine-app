import Foundation
import Speech
import AVFoundation
import UIKit
import Capacitor
import PoutineMobileCore
import PoutineSyncCore
import PoutineSpeechAnalyzer
import PoutineSpeechCore
import PoutineCapture

private typealias ErrorCode = NativePluginContracts.PoutineSpeech.ErrorCode

/// Capacitor plugin for on-device speech-to-text transcription.
///
/// JS name: "PoutineSpeech"
///
/// Default engine: SpeechAnalyzer + SpeechTranscriber (iOS 26; on-device,
/// punctuated, volatile results as live ghost text). SFSpeechRecognizer is
/// only used where SpeechAnalyzer reports unavailable for the locale (with
/// requiresOnDeviceRecognition when "on-device only" is on, and punctuation).
///
/// Audio retention (E2): recordings live only in temp until
/// their transcript is returned, then they are deleted; a failed
/// transcription keeps the file in temp (never the vault) for a retry.
///
/// One instance per bridge (per iPad window), but one microphone and one `AVAudioSession`
/// per process: a start claims `AudioSessionOwner.shared` first, and while another
/// window (or a quick capture) records the start is refused with `MICROPHONE_BUSY` — a
/// recording never stops because another window was tapped. Learn listening playback yields:
/// a start takes the session from it and the player pauses. This instance only deactivates
/// the session while it holds it (or nobody does). Session data (results,
/// levels, errors) goes to the owning window only; `microphoneState` goes to every window,
/// tagged `this-window` / `other-window` / `free`.
// isolation: audio callbacks hop to the main queue before they notify or stop the session.
@objc(PoutineSpeechPlugin)
public class PoutineSpeechPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
@objc public let identifier = "PoutineSpeechPlugin"
@objc public let jsName = "PoutineSpeech"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getPermissionState", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "startRecording", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "stopRecordingAndTranscribe", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "startStreaming", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "stopStreaming", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "retryRecordedTranscription", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "failedRecordedTranscriptions", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "discardRecordedTranscription", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getEngineAvailability", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "prepareEngine", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pendingTranscriptJournal", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "acknowledgeTranscriptJournal", returnType: CAPPluginReturnPromise),
  ]

  private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
  private var recognitionTask: SFSpeechRecognitionTask?
  private var recordedRecognitionTasks: [UUID: SFSpeechRecognitionTask] = [:]
  /// Retry tags of the recordings in flight, by file: a failed one is kept under its tag (see RecordedAudioRetention).
  private var recordedRetryTags: [URL: RecordedRetryTag] = [:]
  /// Kept clips being retried: a retry returns the text and leaves the clip until the renderer discards it.
  private var retryingRecordedURLs: Set<URL> = []
  /// The streaming recording's audio, written beside the stream so a failed one can be retried.
  private var streamingClip: StreamingClip?
  private var streamingClipTag: RecordedRetryTag?
  private var streamingFinalCount = 0
  private var streamingFatal = false
  private var audioEngine: AVAudioEngine?
  private var recognizer: SFSpeechRecognizer?
  private var audioRecorder: AVAudioRecorder?
  private var audioRecordingURL: URL?
  private var audioLevelTimer: Timer?
  private var streamingSessionId = UUID()
  private var streamingRecognitionGeneration = 0
  private var streamingRestartWorkItem: DispatchWorkItem?
  private var streamingBackoff = StreamingRestartBackoff()
  // Periodic finalization (see StreamingFinalizationPolicy): the current
  // request's segment state, requests that were ended and await their final,
  // and a main-thread timer that rotates the request on pause / every 45 s.
  private let streamingFinalizationPolicy = StreamingFinalizationPolicy()
  private var streamingSegment: StreamingSegmentState?
  private var finalizingSegments = StreamingFinalizingSegments()
  private var finalizingTasks: [Int: (task: SFSpeechRecognitionTask, timeout: DispatchWorkItem)] = [:]
  private var streamingFinalizationTimer: Timer?
  private var streamingConfig: (locale: Locale, requireOnDevice: Bool)?
  private var pendingStreamingStopCall: CAPPluginCall?
  // Background recording (E2): the `audio` UIBackgroundMode
  // keeps capture running when the app backgrounds or the screen locks.
  // Interruptions pause/resume, route changes restart the input tap, and
  // only Stop / an unresumed interruption / low storage end a recording.
  private let recordingPolicy = BackgroundRecordingPolicy()
  private var recordingPaused = false
  private var recordingLifecycleObservers: [NSObjectProtocol] = []
  private var storageCheckTimer: Timer?
  private static let logger = PoutineNativeLogger(category: "speech")
  /// The live SpeechAnalyzer session (default engine); nil on the SFSpeech path.
  private var analyzerSession: SpeechAnalyzerLiveSession?
  private let analyzerEngine = AppleSpeechAnalyzerEngine()
  /// Generation for SpeechAnalyzer startup. `stop` rotates it before the in-flight start can
  /// call `session.start` / `engine.start` (see `SpeechAnalyzerLiveStart`).
  private let analyzerLiveStart = SpeechAnalyzerLiveStart()
  /// Background-recording durability (E2): every streaming final is
  /// journaled (text only, app container) until the web layer commits it.
  private let transcriptJournal = SpeechTranscriptJournal(directory: SpeechTranscriptJournal.defaultDirectory())
  /// Set by `startStreaming` when the caller asks for a journal (`recordingId` + `ownerId`).
  private var journalContext: (recordingId: String, ownerId: String)?
  private static let launchSweep = OncePerProcess()
  /// This bridge's claim on the process's one microphone.
  private let microphoneClaimant = UUID()
  private var microphone: AudioSessionOwner { .shared }
  private var microphoneSubscription: NativeEventFanout<AudioSessionClaim?>.Subscription?

  override public func load() {
    // Once per process, when nothing is recording yet: delete recordings a crash or kill
    // left in temp and expired retry audio (never keep audio for a transcript). A second
    // window's load must not: the first window's recording is in temp too.
    Self.launchSweep.run { RecordedAudioRetention.sweep() }
    // Journals nobody recovered within 7 days are dropped.
    transcriptJournal.prune()
    let claimant = microphoneClaimant
    microphoneSubscription = microphone.events.subscribe { [weak self] claim in
      // The microphone's state: playback holds the session but yields to a recording.
      let holder = claim?.kind.usesMicrophone == true ? claim : nil
      var data: [String: Any] = ["state": holder == nil ? "free" : holder?.owner == claimant ? "this-window" : "other-window"]
      if let kind = holder?.kind { data["kind"] = kind.rawValue }
      self?.notifyListeners("microphoneState", data: data)
    }
  }

  /// The window closed (its bridge went away): stop what it captured and give the
  /// microphone back, so another window can record.
  deinit {
    if let microphoneSubscription { AudioSessionOwner.shared.events.unsubscribe(microphoneSubscription) }
    for observer in recordingLifecycleObservers { NotificationCenter.default.removeObserver(observer) }
    guard AudioSessionOwner.shared.holds(microphoneClaimant) else { return }
    audioEngine?.stop()
    audioRecorder?.stop()
    recognitionTask?.cancel()
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) // best-effort: releasing the audio session never fails the caller
    AudioSessionOwner.shared.release(microphoneClaimant)
  }

  /// Take the process's microphone for this window, or reject `call` with `MICROPHONE_BUSY`.
  private func claimMicrophone(_ kind: AudioSessionUse, for call: CAPPluginCall, recordingId: String? = nil) -> Bool {
    do {
      try microphone.claim(microphoneClaimant, kind: kind, recordingId: recordingId)
      return true
    } catch {
      emitDebug("microphone.busy", message: error.localizedDescription)
      call.reject(error.localizedDescription, code: ErrorCode.microphoneBusy)
      return false
    }
  }

  private func releaseMicrophone() {
    microphone.release(microphoneClaimant)
  }

  /// Deactivate the shared audio session, unless another window (or a quick capture) holds
  /// the microphone: deactivating it would cut that recording off.
  private func deactivateAudioSession(notifyingOthers: Bool) {
    guard microphone.mayDeactivateSession(microphoneClaimant) else { return }
    try? AVAudioSession.sharedInstance().setActive(false, options: notifyingOthers ? .notifyOthersOnDeactivation : []) // best-effort: releasing the audio session never fails the caller
  }

  // MARK: requestPermission

  /// SpeechAnalyzer needs only the microphone; the SFSpeech fallback also
  /// needs Speech Recognition authorization.
  private var speechRecognitionRequired: Bool {
    !SpeechAnalyzerSupport.isAvailable
  }

  @objc func requestPermission(_ call: CAPPluginCall) {
    let speechRequired = speechRecognitionRequired
    Task { [weak self] in
      let micGranted = await PermissionRequests.microphone()
      let status = speechRequired ? await PermissionRequests.speechRecognition() : SFSpeechRecognizer.authorizationStatus()
      let missing = SpeechPermissionMessages.missing(microphone: micGranted, speech: status == .authorized, speechRequired: speechRequired)
      var data: [String: Any] = ["granted": missing == nil, "speechStatus": status.statusString]
      if let missing { data["missing"] = missing.rawValue }
      call.resolve(data)
      if missing == nil {
        self?.notifyListeners("permissionGranted", data: [:])
      }
    }
  }

  // MARK: getPermissionState

  @objc func getPermissionState(_ call: CAPPluginCall) {
    let speech = SFSpeechRecognizer.authorizationStatus()
    let mic = AVCaptureDevice.authorizationStatus(for: .audio)
    let speechRequired = speechRecognitionRequired
    call.resolve([
      "speech": speech.statusString,
      "microphone": mic.permissionString,
      "canRecord": mic == .authorized && (!speechRequired || speech == .authorized),
      "speechRequired": speechRequired,
    ])
  }

  // MARK: startRecording

  @objc func startRecording(_ call: CAPPluginCall) {
    guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
      return call.reject(SpeechPermissionMessages.microphoneDenied, code: ErrorCode.permissionMicrophone)
    }
    guard !speechRecognitionRequired || SFSpeechRecognizer.authorizationStatus() == .authorized else {
      return call.reject(SpeechPermissionMessages.speechDenied, code: ErrorCode.permissionSpeech)
    }
    guard claimMicrophone(.recording, for: call) else { return }

    stopCurrentSession()
    stopRecordingSession(deleteFile: true)

    do {
      try configureRecordingAudioSession()

      let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("poutine-speech-\(UUID().uuidString)")
        .appendingPathExtension("m4a")
      let settings: [String: Any] = [
        AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
        AVSampleRateKey: 44_100,
        AVNumberOfChannelsKey: 1,
        AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
      ]
      let recorder = try AVAudioRecorder(url: url, settings: settings)
      recorder.isMeteringEnabled = true
      guard recorder.record() else {
        stopRecordingSession(deleteFile: true)
        releaseMicrophone()
        return call.reject("Unable to start audio recording", code: ErrorCode.failed)
      }
      audioRecordingURL = url
      audioRecorder = recorder
      startAudioLevelMetering()
      startRecordingLifecycleObservation()
      call.resolve(["ok": true])
    } catch {
      stopRecordingSession(deleteFile: true)
      if error is MicrophoneClaimLost {
        abandonStartAfterLostClaim(call)
        return
      }
      releaseMicrophoneIfHeld()
      call.reject("Unable to start audio recording: \(error.localizedDescription)", code: ErrorCode.failed)
    }
  }

  // MARK: stopRecordingAndTranscribe

  @objc func stopRecordingAndTranscribe(_ call: CAPPluginCall) {
    let locale = call.getString("language").flatMap { Locale(identifier: $0) } ?? Locale.current
    let requireOnDevice = call.getBool("requireOnDevice") ?? false
    guard let url = audioRecordingURL else {
      return call.reject("No audio recording is active", code: ErrorCode.notFound)
    }
    // A failed clip is kept only when the caller names it (retryId) and its owner.
    if let retryId = call.getString("retryId"), !retryId.isEmpty, let ownerId = call.getString("retryOwnerId"), !ownerId.isEmpty {
      recordedRetryTags[url] = RecordedRetryTag(retryId: retryId, ownerId: ownerId, language: call.getString("language"), requireOnDevice: requireOnDevice)
    }
    finishRecordingSession()

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
      self?.transcribeRecordedFile(url: url, locale: locale, requireOnDevice: requireOnDevice, call: call)
    }
  }

  // MARK: startStreaming

  @objc func startStreaming(_ call: CAPPluginCall) {
    let locale = call.getString("language").flatMap { Locale(identifier: $0) } ?? Locale.current
    let requireOnDevice = call.getBool("requireOnDevice") ?? false
    var requestedJournal: (recordingId: String, ownerId: String)?
    if let recordingId = call.getString("recordingId"), !recordingId.isEmpty, let ownerId = call.getString("ownerId"), !ownerId.isEmpty {
      requestedJournal = (recordingId, ownerId)
    }
    streamingClipTag = nil
    if let retryId = call.getString("retryId"), !retryId.isEmpty, let ownerId = call.getString("retryOwnerId"), !ownerId.isEmpty {
      streamingClipTag = RecordedRetryTag(retryId: retryId, ownerId: ownerId, language: call.getString("language"), requireOnDevice: requireOnDevice)
    }
    emitDebug("startStreaming.request", details: ["locale": locale.identifier, "requireOnDevice": requireOnDevice])

    guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
      emitDebug("startStreaming.reject", message: SpeechPermissionMessages.microphoneDenied)
      return call.reject(SpeechPermissionMessages.microphoneDenied, code: ErrorCode.permissionMicrophone)
    }
    // The claim names the journaled recording: while it records, no window recovers it.
    guard claimMicrophone(.streaming, for: call, recordingId: requestedJournal?.recordingId) else { return }
    journalContext = requestedJournal

    Task { @MainActor [weak self] in
      guard let self else { return }
      let choice = await self.speechEngineChoice(locale: locale, requireOnDevice: requireOnDevice, recordingKept: false)
      // stopStreaming during this await releases the claim: stopCanComplete is true while
      // no segment is finalizing. Do not configure the session or release a claim we lost.
      guard self.microphone.holds(self.microphoneClaimant) else {
        self.abandonStartAfterLostClaim(call)
        return
      }
      switch choice {
      case .speechAnalyzer:
        self.startAnalyzerStreaming(call, locale: locale)
      case .sfSpeech:
        self.startSFSpeechStreaming(call, locale: locale, requireOnDevice: requireOnDevice)
      case .unavailable(let reason):
        self.emitDebug("startStreaming.reject", message: reason)
        self.releaseMicrophone()
        let missing = reason == speechSystemDownloadMessage(surface: speechDownloadSurface(), recordingKept: false)
        call.reject(reason, code: missing ? ErrorCode.assetMissing : ErrorCode.unavailable)
      }
    }
  }

  private func speechEngineChoice(locale: Locale, requireOnDevice: Bool, recordingKept: Bool) async -> SpeechEngineChoice {
    let analyzerLocale = await SpeechAnalyzerSupport.supportedLocale(for: locale)
    let readiness = await SpeechAnalyzerSupport.assetState(for: locale).readiness
    let recognizer = SFSpeechRecognizer(locale: locale)
    return selectSpeechEngine(SpeechEngineSelectionInput(
      analyzerAvailable: SpeechAnalyzerSupport.isAvailable,
      analyzerLocaleSupported: analyzerLocale != nil,
      sfSpeechAvailable: recognizer?.isAvailable ?? false,
      sfSpeechSupportsOnDevice: recognizer?.supportsOnDeviceRecognition ?? false,
      requireOnDevice: requireOnDevice,
      localeIdentifier: locale.identifier,
      analyzerAssetReadiness: readiness,
      downloadSurface: speechDownloadSurface(),
      recordingKept: recordingKept
    ))
  }

  /// Default path: AVAudioEngine tap → SpeechAnalyzer (in memory, no file).
  /// Volatile results are emitted as `isFinal: false` (ghost text), finals
  /// as `isFinal: true` (committed, punctuated).
  private func startAnalyzerStreaming(_ call: CAPPluginCall, locale: Locale) {
    stopCurrentSession()
    let engine = AVAudioEngine()
    audioEngine = engine
    streamingSessionId = UUID()
    let sessionId = streamingSessionId
    do {
      try configureRecordingAudioSession()
    } catch {
      emitDebug("startStreaming.audioSessionError", message: error.localizedDescription)
      audioEngine = nil
      if error is MicrophoneClaimLost {
        abandonStartAfterLostClaim(call)
        return
      }
      releaseMicrophoneIfHeld()
      return call.reject("Unable to configure audio session: \(error.localizedDescription)", code: ErrorCode.failed)
    }
    let inputFormat = engine.inputNode.outputFormat(forBus: 0)
    let session = SpeechAnalyzerLiveSession(
      locale: locale,
      onUpdate: { [weak self] update in
        DispatchQueue.main.async { self?.emitAnalyzerUpdate(update, sessionId: sessionId) }
      },
      onError: { [weak self] error in
        DispatchQueue.main.async {
          guard let self, self.streamingSessionId == sessionId else { return }
          self.stopRecordingFatally(message: error.localizedDescription)
        }
      }
    )
    analyzerSession = session
    streamingFinalCount = 0
    streamingFatal = false
    streamingClip = streamingClipTag.flatMap { StreamingClip(format: inputFormat, tag: $0) }
    installStreamingTap(on: engine)
    Task { @MainActor [weak self] in
      guard let self else { return }
      do {
        try await self.analyzerLiveStart.startStreaming(
          downloadSurface: speechDownloadSurface(),
          assetState: { await SpeechAnalyzerSupport.assetState(for: locale).readiness },
          sessionStart: { try await session.start(inputFormat: inputFormat) },
          engineStart: {
            guard self.microphone.holds(self.microphoneClaimant) else { throw MicrophoneClaimLost() }
            guard self.streamingSessionId == sessionId else { throw SpeechAnalyzerLiveStartError.cancelled }
            engine.prepare()
            try engine.start()
            guard self.streamingSessionId == sessionId else { throw SpeechAnalyzerLiveStartError.cancelled }
          },
          sessionCancel: { await session.cancel() }
        )
        let decision = speechAnalyzerStartDecision(
          engineStarted: true,
          generationStillCurrent: self.streamingSessionId == sessionId && self.audioEngine === engine
        )
        guard decision == .resolveStarted else { throw SpeechAnalyzerLiveStartError.cancelled }
        self.startRecordingLifecycleObservation()
        self.emitDebug("startStreaming.started", details: ["sessionId": sessionId.uuidString, "engine": "speechAnalyzer"])
        call.resolve(["ok": true, "engine": "apple-speechanalyzer"])
      } catch let error as SpeechAnalyzerLiveStartError {
        switch error {
        case .assetsNotReady(let reason):
          self.emitDebug("startStreaming.reject", message: reason)
          self.stopCurrentSession()
          self.releaseMicrophone()
          call.reject(reason, code: ErrorCode.assetMissing)
        case .cancelled:
          await session.cancel()
          let stillThisStart = self.streamingSessionId == sessionId && self.audioEngine === engine
          guard self.microphone.holds(self.microphoneClaimant) else {
            if stillThisStart { self.dropUnstartedAnalyzer(engine: engine) }
            self.abandonStartAfterLostClaim(call)
            return
          }
          if stillThisStart {
            self.dropUnstartedAnalyzer(engine: engine)
            self.releaseMicrophone()
          }
          call.reject(SpeechAnalyzerLiveStartError.cancelled.localizedDescription, code: ErrorCode.cancelled)
        }
      } catch {
        self.emitDebug("startStreaming.error", message: error.localizedDescription)
        guard self.microphone.holds(self.microphoneClaimant) else {
          await session.cancel()
          self.dropUnstartedAnalyzer(engine: engine)
          self.abandonStartAfterLostClaim(call)
          return
        }
        self.stopCurrentSession()
        self.releaseMicrophone()
        call.reject("Unable to start speech recognition: \(error.localizedDescription)", code: ErrorCode.failed)
      }
    }
  }

  private func emitAnalyzerUpdate(_ update: SpeechTranscriptUpdate, sessionId: UUID) {
    guard streamingSessionId == sessionId else { return }
    switch update {
    case .volatile(let text):
      emitTranscriptionResult(text: text, isFinal: false, confidence: 0)
    case .final(let text):
      emitTranscriptionResult(text: text, isFinal: true, confidence: 0)
    }
  }

  /// Every streaming result goes out here; finals are journaled first (durably)
  /// and carry `recordingId` + `segmentIndex` so the web layer can acknowledge
  /// them once they are in the transcript.
  private func emitTranscriptionResult(text: String, isFinal: Bool, confidence: Double) {
    var data: [String: Any] = ["text": text, "isFinal": isFinal, "confidence": confidence]
    if isFinal, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { streamingFinalCount += 1 }
    if isFinal, let context = journalContext, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      do {
        let index = try transcriptJournal.append(recordingId: context.recordingId, ownerId: context.ownerId, text: text)
        data["recordingId"] = context.recordingId
        data["segmentIndex"] = index
      } catch {
        emitDebug("journal.appendFailed", message: error.localizedDescription)
      }
    }
    notifyListeners("transcriptionResult", data: data)
  }

  // MARK: transcript journal (E2)

  /// Left-over segments only: never those of the recording any window is streaming now
  /// (`AudioSessionOwner`), which that window commits itself (APP-5).
  @objc func pendingTranscriptJournal(_ call: CAPPluginCall) {
    let segments = transcriptJournal.pending(excluding: microphone.liveRecordingIds).map { segment -> [String: Any] in
      [
        "recordingId": segment.recordingId,
        "ownerId": segment.ownerId,
        "index": segment.index,
        "text": segment.text,
        "recordedAt": segment.recordedAt,
      ]
    }
    call.resolve(["segments": segments])
  }

  @objc func acknowledgeTranscriptJournal(_ call: CAPPluginCall) {
    guard let recordingId = call.getString("recordingId"), let throughIndex = call.getInt("throughIndex") else {
      return call.reject("recordingId and throughIndex are required", code: ErrorCode.invalidRequest)
    }
    do {
      try transcriptJournal.acknowledge(recordingId: recordingId, throughIndex: throughIndex)
      call.resolve(["ok": true])
    } catch {
      call.reject(error.localizedDescription, code: ErrorCode.failed)
    }
  }

  /// Fallback path: SFSpeechRecognizer streaming (only where SpeechAnalyzer
  /// is unavailable for the locale).
  private func startSFSpeechStreaming(_ call: CAPPluginCall, locale: Locale, requireOnDevice: Bool) {
    guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
      emitDebug("startStreaming.reject", message: SpeechPermissionMessages.speechDenied)
      releaseMicrophone()
      return call.reject(SpeechPermissionMessages.speechDenied, code: ErrorCode.permissionSpeech)
    }

    stopCurrentSession()

    let newRecognizer = SFSpeechRecognizer(locale: locale)
    guard let rec = newRecognizer, rec.isAvailable else {
      emitDebug("startStreaming.reject", message: "Speech recognizer is not available for locale \(locale.identifier)")
      releaseMicrophone()
      return call.reject("Speech recognizer is not available for locale \(locale.identifier)", code: ErrorCode.unavailable)
    }
    rec.defaultTaskHint = .dictation
    recognizer = rec

    let engine = AVAudioEngine()
    audioEngine = engine
    streamingSessionId = UUID()
    streamingBackoff = StreamingRestartBackoff()

    do {
      try configureRecordingAudioSession()
    } catch {
      emitDebug("startStreaming.audioSessionError", message: error.localizedDescription)
      if error is MicrophoneClaimLost {
        audioEngine = nil
        abandonStartAfterLostClaim(call)
        return
      }
      stopCurrentSession()
      releaseMicrophoneIfHeld()
      return call.reject("Unable to configure audio session: \(error.localizedDescription)", code: ErrorCode.failed)
    }

    installStreamingTap(on: engine)

    do {
      try startStreamingRecognitionTask(sessionId: streamingSessionId, locale: locale, requireOnDevice: requireOnDevice)
      try engine.start()
      streamingConfig = (locale, requireOnDevice)
      startStreamingFinalizationTimer(sessionId: streamingSessionId)
      startRecordingLifecycleObservation()
      emitDebug("startStreaming.started", details: ["sessionId": streamingSessionId.uuidString, "engine": "sfSpeech"])
      call.resolve(["ok": true, "engine": "apple-sfspeech"])
    } catch {
      emitDebug("startStreaming.error", message: error.localizedDescription)
      guard microphone.holds(microphoneClaimant) else {
        audioEngine = nil
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        recognitionRequest = nil
        recognitionTask?.cancel()
        recognitionTask = nil
        abandonStartAfterLostClaim(call)
        return
      }
      stopCurrentSession()
      releaseMicrophone()
      call.reject("Unable to start audio engine: \(error.localizedDescription)", code: ErrorCode.failed)
    }
  }

  // MARK: stopStreaming

  @objc func stopStreaming(_ call: CAPPluginCall) {
    analyzerLiveStart.stop()
    emitDebug("stopStreaming.request", details: ["sessionId": streamingSessionId.uuidString])
    DispatchQueue.main.async { [weak self] in
      guard let self else { return call.resolve(["ok": true]) }
      if self.analyzerSession != nil {
        self.finishAnalyzerStreaming { call.resolve(["ok": true]) }
      } else {
        self.beginGracefulStreamingStop(call)
      }
    }
  }

  /// Stop capture, let SpeechAnalyzer finalize everything it heard (the
  /// trailing ghost text is committed), then tear down only this turn.
  private func finishAnalyzerStreaming(then completion: @escaping @Sendable () -> Void) {
    analyzerLiveStart.stop()
    guard let session = analyzerSession else { return completion() }
    let capturedSession = session
    let capturedEngine = audioEngine
    let capturedSessionId = streamingSessionId
    let capturedClip = streamingClip
    streamingClip = nil
    if analyzerSession === capturedSession { analyzerSession = nil }
    stopRecordingLifecycleObservation()
    stopAudioLevelMetering()
    if let capturedEngine, audioEngine === capturedEngine {
      audioEngine = nil
      capturedEngine.stop()
      capturedEngine.inputNode.removeTap(onBus: 0)
    }
    Task { @MainActor [weak self] in
      await boundedSpeechAnalyzerFinish { await capturedSession.finish() }
      // The recording failed (it stopped on an error, or heard audio and finished no sentence): keep its clip for a retry.
      if let self { capturedClip?.finish(hadFatalError: self.streamingFatal, finalCount: self.streamingFinalCount) } else { capturedClip?.finish(hadFatalError: false, finalCount: 1) }
      guard let self else {
        completion()
        return
      }
      let capturedEngineIsCurrent = self.audioEngine == nil || self.audioEngine === capturedEngine
      if speechAnalyzerFinishShouldRelease(
        capturedSessionId: capturedSessionId,
        currentSessionId: self.streamingSessionId,
        capturedEngineIsCurrent: capturedEngineIsCurrent
      ) {
        self.stopCurrentSession()
        self.releaseMicrophone()
      }
      completion()
    }
  }

  /// Stops capture but lets the recognizer finalize what it already heard:
  /// resolves once the last request delivered its final, or after at most
  /// `finalResultTimeout` (then the last partial is emitted as final).
  /// Cancelling immediately used to drop the last words.
  private func beginGracefulStreamingStop(_ call: CAPPluginCall) {
    if let previous = pendingStreamingStopCall { previous.resolve(["ok": true]) }
    pendingStreamingStopCall = call
    finalizeStreamingCapture()
    completeGracefulStreamingStopIfReady()
  }

  /// Stops the engine and the finalization timer, and hands the live recognition request to
  /// `beginFinalizing` so what it already heard is delivered.
  private func finalizeStreamingCapture() {
    finalizingSegments.requestStop()
    stopStreamingFinalizationTimer()
    streamingRestartWorkItem?.cancel()
    streamingRestartWorkItem = nil
    if let engine = audioEngine {
      audioEngine = nil
      engine.stop()
      engine.inputNode.removeTap(onBus: 0)
    }
    if let request = recognitionRequest, let task = recognitionTask {
      let generation = streamingRecognitionGeneration
      recognitionRequest = nil
      recognitionTask = nil
      streamingRecognitionGeneration += 1
      request.endAudio()
      beginFinalizing(generation: generation, task: task, segment: streamingSegment)
      streamingSegment = nil
    }
  }

  private func completeGracefulStreamingStopIfReady() {
    guard let call = pendingStreamingStopCall, finalizingSegments.stopCanComplete else { return }
    pendingStreamingStopCall = nil
    stopCurrentSession()
    releaseMicrophone()
    call.resolve(["ok": true])
  }

  // MARK: Background recording

  /// This window no longer holds the microphone (a stop released it during an await).
  private struct MicrophoneClaimLost: Error {}

  /// Settles the start call without touching `AVAudioSession` or releasing a claim we do not hold.
  private func abandonStartAfterLostClaim(_ call: CAPPluginCall) {
    call.reject("Speech recording stopped before it started.", code: ErrorCode.cancelled)
  }

  /// Drops an analyzer that never started the engine, without deactivating the shared session.
  private func dropUnstartedAnalyzer(engine: AVAudioEngine) {
    analyzerSession = nil
    audioEngine = nil
    engine.inputNode.removeTap(onBus: 0)
  }

  private func releaseMicrophoneIfHeld() {
    guard microphone.holds(microphoneClaimant) else { return }
    releaseMicrophone()
  }

  /// `.playAndRecord` keeps other audio (a call on the same iPad, music)
  /// ducked instead of muted, accepts Bluetooth (AirPods) input, and — with
  /// the `audio` UIBackgroundMode — keeps capturing while the app is in the
  /// background or the screen is locked. The system microphone indicator
  /// stays visible the whole time. Set only while this window still holds the claim.
  private func configureRecordingAudioSession() throws {
    let session = AVAudioSession.sharedInstance()
    let configured = try microphone.configureWhileHeld(by: microphoneClaimant) {
      try session.setCategory(.playAndRecord, mode: .default, options: [.duckOthers, .allowBluetoothHFP, .defaultToSpeaker])
    }
    guard configured else { throw MicrophoneClaimLost() }
    try session.setActive(true)
  }

  private func installStreamingTap(on engine: AVAudioEngine) {
    let inputNode = engine.inputNode
    let format = inputNode.outputFormat(forBus: 0)
    // Captured, not read from self on the audio thread (V-M2).
    let analyzer = analyzerSession
    let clip = streamingClip
    inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      guard let self else { return }
      clip?.append(buffer)
      if let analyzer {
        analyzer.append(buffer)
      } else {
        self.recognitionRequest?.append(buffer)
      }
      let level = self.audioLevelData(buffer: buffer)
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.notifyAudioLevel(averagePower: level.averagePower, peakPower: level.peakPower)
      }
    }
  }

  private func startRecordingLifecycleObservation() {
    stopRecordingLifecycleObservation()
    recordingPaused = false
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    recordingLifecycleObservers = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
        guard let event = Self.interruptionEvent(note) else { return }
        self?.handleRecordingEvent(event)
      },
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] note in
        self?.handleRecordingEvent(.routeChanged(Self.routeChange(note)))
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
        self?.handleRecordingEvent(.mediaServicesReset)
      },
    ]
    let interval = recordingPolicy.storageCheckInterval
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.recordingLifecycleObservers.isEmpty else { return }
      self.storageCheckTimer?.invalidate()
      self.storageCheckTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
        guard let available = Self.availableTemporaryStorageBytes() else { return }
        self?.handleRecordingEvent(.storageChecked(availableBytes: available))
      }
    }
  }

  private func stopRecordingLifecycleObservation() {
    let center = NotificationCenter.default
    for observer in recordingLifecycleObservers {
      center.removeObserver(observer)
    }
    recordingLifecycleObservers.removeAll()
    recordingPaused = false
    let timer = storageCheckTimer
    storageCheckTimer = nil
    if Thread.isMainThread {
      timer?.invalidate()
    } else {
      DispatchQueue.main.async { timer?.invalidate() }
    }
  }

  private func handleRecordingEvent(_ event: SpeechRecordingEvent) {
    let action = recordingPolicy.action(for: event, isPaused: recordingPaused)
    emitDebug("recording.lifecycle", details: ["event": String(describing: event), "action": String(describing: action)])
    switch action {
    case .none:
      return
    case .pause(let reason):
      recordingPaused = true
      audioEngine?.pause()
      audioRecorder?.pause()
      notifyListeners("recordingState", data: ["state": "paused", "message": reason.message])
    case .resume:
      do {
        try configureRecordingAudioSession()
        if let engine = audioEngine { try engine.start() }
        audioRecorder?.record()
        recordingPaused = false
        notifyListeners("recordingState", data: ["state": "recording"])
      } catch {
        stopRecordingFatally(message: "Recording stopped: could not resume the microphone (\(error.localizedDescription)).")
      }
    case .restartEngine:
      guard let engine = audioEngine else { return }
      engine.stop()
      engine.inputNode.removeTap(onBus: 0)
      installStreamingTap(on: engine)
      do {
        try configureRecordingAudioSession()
        engine.prepare()
        try engine.start()
      } catch {
        stopRecordingFatally(message: "Recording stopped: the microphone changed and could not restart (\(error.localizedDescription)).")
      }
    case .stop(let reason):
      stopRecordingFatally(message: "Recording stopped: \(reason.message)")
    }
  }

  /// Ends the recording on its own and tells JS (a fatal transcriptionError
  /// stops the live transcript / finishes the dictation visibly). A streaming
  /// session commits what it already heard first; a dictation recording keeps
  /// its file so JS can still transcribe it.
  private func stopRecordingFatally(message: String) {
    streamingFatal = true
    stopRecordingLifecycleObservation()
    if analyzerSession != nil {
      // Commit what SpeechAnalyzer already heard, then tell JS.
      finishAnalyzerStreaming { [weak self] in
        self?.notifyListeners("transcriptionError", data: ["message": message, "fatal": true])
      }
      return
    }
    if audioEngine != nil {
      finalizeStreamingCapture()
    }
    if audioRecorder != nil {
      stopAudioLevelMetering()
      audioRecorder?.stop()
      audioRecorder = nil
    }
    releaseMicrophone()
    notifyListeners("transcriptionError", data: ["message": message, "fatal": true])
  }

  private static func interruptionEvent(_ note: Notification) -> SpeechRecordingEvent? {
    guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: raw) else { return nil }
    switch type {
    case .began:
      return .interruptionBegan
    case .ended:
      let optionsRaw = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
      return .interruptionEnded(shouldResume: AVAudioSession.InterruptionOptions(rawValue: optionsRaw).contains(.shouldResume))
    @unknown default:
      return nil
    }
  }

  private static func routeChange(_ note: Notification) -> SpeechRouteChange {
    guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
          let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return .other }
    switch reason {
    case .oldDeviceUnavailable: return .oldDeviceUnavailable
    case .newDeviceAvailable: return .newDeviceAvailable
    case .categoryChange: return .categoryChange
    default: return .other
    }
  }

  private static func availableTemporaryStorageBytes() -> Int64? {
    let values = try? FileManager.default.temporaryDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]) // best-effort: a capacity probe that fails leaves the check to the next recording
    return values?.volumeAvailableCapacityForImportantUsage
  }

  // MARK: Helpers

  private func transcribeRecordedFile(url: URL, locale: Locale, requireOnDevice: Bool, call: CAPPluginCall) {
    guard FileManager.default.fileExists(atPath: url.path) else {
      return call.reject("Recorded audio file is unavailable", code: ErrorCode.unavailable)
    }
    Task { @MainActor [weak self] in
      guard let self else { return }
      let surface = speechDownloadSurface()
      switch await self.speechEngineChoice(locale: locale, requireOnDevice: requireOnDevice, recordingKept: true) {
      case .speechAnalyzer:
        do {
          let text = try await SpeechAnalyzerSupport.transcribeFile(at: url, locale: locale, surface: surface, recordingKept: true)
          if text.isEmpty {
            self.finishRecordedAudio(url, outcome: .noSpeech)
            call.resolve(["text": "", "accepted": false, "reason": "no-speech"])
          } else {
            self.finishRecordedAudio(url, outcome: .transcribed)
            call.resolve(["text": text, "accepted": true, "confidence": 1])
          }
        } catch let error as SpeechAnalyzerLiveStartError {
          self.finishRecordedAudio(url, outcome: .failed)
          if case .assetsNotReady(let reason) = error {
            call.reject(reason, code: ErrorCode.assetMissing)
          } else {
            call.reject("Unable to transcribe audio: \(error.localizedDescription) \(Self.retryHint)", code: ErrorCode.failed)
          }
        } catch {
          self.finishRecordedAudio(url, outcome: .failed)
          call.reject("Unable to transcribe audio: \(error.localizedDescription) \(Self.retryHint)", code: ErrorCode.failed)
        }
      case .sfSpeech:
        self.transcribeRecordedFileWithSFSpeech(url: url, locale: locale, requireOnDevice: requireOnDevice, call: call)
      case .unavailable(let reason):
        self.finishRecordedAudio(url, outcome: .failed)
        let missing = reason == speechSystemDownloadMessage(surface: surface, recordingKept: true)
        call.reject(missing ? reason : "\(reason) \(Self.retryHint)", code: missing ? ErrorCode.assetMissing : ErrorCode.unavailable)
      }
    }
  }

  private static let retryHint = "The recording stays on this device (never in your vault) so it can be retried."

  private func transcribeRecordedFileWithSFSpeech(url: URL, locale: Locale, requireOnDevice: Bool, call: CAPPluginCall) {
    guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
      finishRecordedAudio(url, outcome: .failed)
      return call.reject(SpeechPermissionMessages.speechDenied, code: ErrorCode.permissionSpeech)
    }
    guard let rec = SFSpeechRecognizer(locale: locale), rec.isAvailable else {
      finishRecordedAudio(url, outcome: .failed)
      return call.reject("Speech recognizer is not available for locale \(locale.identifier). \(Self.retryHint)", code: ErrorCode.unavailable)
    }
    rec.defaultTaskHint = .dictation
    recognizer = rec

    let request = SFSpeechURLRecognitionRequest(url: url)
    request.shouldReportPartialResults = false
    request.addsPunctuation = true
    if requireOnDevice { request.requiresOnDeviceRecognition = true }

    var didComplete = false
    let taskId = UUID()
    let task = rec.recognitionTask(with: request) { [weak self] result, error in
      guard let self, !didComplete else { return }
      if let result, result.isFinal {
        didComplete = true
        let text = result.bestTranscription.formattedString
        let confidence = Double(result.bestTranscription.segments.last?.confidence ?? 0)
        self.recordedRecognitionTasks[taskId] = nil
        self.finishRecordedAudio(url, outcome: .transcribed)
        call.resolve([
          "text": text,
          "accepted": true,
          "confidence": confidence,
        ])
        return
      }
      if let error {
        didComplete = true
        self.recordedRecognitionTasks[taskId] = nil
        if self.isRecoverableEmptySpeechRecognitionError(error) {
          self.finishRecordedAudio(url, outcome: .noSpeech)
          call.resolve([
            "text": "",
            "accepted": false,
            "reason": "no-speech",
          ])
          return
        }
        self.finishRecordedAudio(url, outcome: .failed)
        call.reject("Unable to transcribe audio: \(error.localizedDescription) \(Self.retryHint)", code: ErrorCode.failed)
      }
    }
    recordedRecognitionTasks[taskId] = task
  }

  /// Applies the owner's audio-retention rule to a recorded file once its
  /// outcome is known: deleted after a transcript (or no speech / discard);
  /// moved to the temp retry directory after a failure — never the vault.
  private func finishRecordedAudio(_ url: URL, outcome: RecordedAudioOutcome) {
    stopAudioLevelMetering()
    if audioRecordingURL == url { audioRecordingURL = nil }
    // A retried clip stays until the renderer has placed the text and discards it.
    if !(retryingRecordedURLs.contains(url) && outcome != .failed) {
      RecordedAudioRetention.finish(url, outcome: outcome, tag: recordedRetryTags[url])
    }
    retryingRecordedURLs.remove(url)
    recordedRetryTags[url] = nil
    emitDebug("recordedAudio.disposition", details: ["outcome": outcome.rawValue])
    deactivateAudioSessionIfSafe()
  }

  // MARK: retryRecordedTranscription

  /// Re-transcribes the recording kept for `retryId` (the clip its failure
  /// named, not the newest one). A success leaves the clip until `discardRecordedTranscription`; a failure keeps
  /// it for another try; a clip past the one-day retention is gone and says so.
  @objc func retryRecordedTranscription(_ call: CAPPluginCall) {
    guard let retryId = call.getString("retryId"), !retryId.isEmpty else {
      return call.reject("A retry id is required.", code: ErrorCode.invalidRequest)
    }
    guard let kept = RecordedAudioRetention.retained(retryId: retryId) else {
      return call.reject(Self.retryGoneMessage, code: ErrorCode.notFound)
    }
    // How it was being transcribed travels with the clip, not with the retry call.
    let locale = kept.tag.language.flatMap { Locale(identifier: $0) } ?? Locale.current
    recordedRetryTags[kept.url] = kept.tag
    retryingRecordedURLs.insert(kept.url)
    transcribeRecordedFile(url: kept.url, locale: locale, requireOnDevice: kept.tag.requireOnDevice, call: call)
  }

  /// Deletes the clip kept for `retryId`, once its recovered text is saved.
  @objc func discardRecordedTranscription(_ call: CAPPluginCall) {
    guard let retryId = call.getString("retryId"), !retryId.isEmpty else {
      return call.reject("A retry id is required.", code: ErrorCode.invalidRequest)
    }
    RecordedAudioRetention.discard(retryId: retryId)
    call.resolve(["ok": true])
  }

  private static let retryGoneMessage = "This recording can no longer be retried: Poutine keeps a failed recording for one day."

  /// The clips kept for `retryOwnerId` (a transcript), oldest first.
  @objc func failedRecordedTranscriptions(_ call: CAPPluginCall) {
    guard let ownerId = call.getString("retryOwnerId"), !ownerId.isEmpty else {
      return call.reject("An owner id is required.", code: ErrorCode.invalidRequest)
    }
    let items = RecordedAudioRetention.retained(ownerId: ownerId).map { ["retryId": $0.tag.retryId, "createdAt": UtcTimestamp.string(from: $0.createdAt)] }
    call.resolve(["items": items])
  }

  // MARK: Engine availability (On-device models screen)

  @objc func getEngineAvailability(_ call: CAPPluginCall) {
    let locale = call.getString("language").flatMap { Locale(identifier: $0) } ?? Locale.current
    Task { @MainActor [weak self] in
      guard let self else { return }
      let availability = await self.analyzerEngine.availability(locale: locale)
      var data: [String: Any] = [
        "engine": self.analyzerEngine.id,
        "state": availability.state.rawValue,
        "languages": availability.languages,
        "managedBySystem": availability.managedBySystem,
      ]
      if let code = availability.reason { data["reasonCode"] = code }
      call.resolve(data)
    }
  }

  @objc func prepareEngine(_ call: CAPPluginCall) {
    let locale = call.getString("language").flatMap { Locale(identifier: $0) } ?? Locale.current
    let consent = call.getBool("consentToSystemDownload") ?? false
    Task { @MainActor [weak self] in
      guard let self else { return }
      do {
        try await self.analyzerEngine.prepare(locale: locale, options: EnginePrepareOptions(consentToSystemDownload: consent) { [weak self] progress in
          DispatchQueue.main.async {
            self?.notifyListeners("engineProgress", data: ["phase": progress.phase.rawValue, "fraction": progress.fraction ?? -1])
          }
        })
        call.resolve(["ok": true])
      } catch let error as OnDeviceEngineError where error == .systemDownloadNeedsConsent {
        call.reject(speechSystemDownloadMessage(surface: speechDownloadSurface(), recordingKept: false), code: ErrorCode.assetMissing)
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  private func stopCurrentSession() {
    analyzerLiveStart.stop()
    emitDebug("stopCurrentSession", details: ["sessionId": streamingSessionId.uuidString, "generation": streamingRecognitionGeneration])
    streamingSessionId = UUID()
    streamingRecognitionGeneration += 1
    streamingRestartWorkItem?.cancel()
    streamingRestartWorkItem = nil
    // A session torn down without finishing keeps no audio.
    streamingClip?.finish(hadFatalError: false, finalCount: 1)
    streamingClip = nil
    stopStreamingFinalizationTimer()
    for entry in finalizingTasks.values {
      entry.timeout.cancel()
      entry.task.cancel()
    }
    finalizingTasks.removeAll()
    finalizingSegments.removeAll()
    streamingSegment = nil
    streamingConfig = nil
    if let call = pendingStreamingStopCall {
      pendingStreamingStopCall = nil
      call.resolve(["ok": true])
    }
    stopAudioLevelMetering()
    stopRecordingLifecycleObservation()
    if let session = analyzerSession {
      analyzerSession = nil
      Task { await session.cancel() }
    }
    let engine = audioEngine
    audioEngine = nil
    engine?.stop()
    engine?.inputNode.removeTap(onBus: 0)
    let request = recognitionRequest
    let task = recognitionTask
    recognitionRequest = nil
    recognitionTask = nil
    request?.endAudio()
    task?.cancel()
    deactivateAudioSession(notifyingOthers: false)
  }

  private func startStreamingRecognitionTask(sessionId: UUID, locale: Locale, requireOnDevice: Bool, finalizePrevious: Bool = false) throws {
    guard streamingSessionId == sessionId else { return }
    guard audioEngine != nil else { return }
    let previousGeneration = streamingRecognitionGeneration
    streamingRecognitionGeneration += 1
    let generation = streamingRecognitionGeneration
    let rec: SFSpeechRecognizer
    if let existing = recognizer {
      rec = existing
    } else if let newRecognizer = SFSpeechRecognizer(locale: locale) {
      newRecognizer.defaultTaskHint = .dictation
      recognizer = newRecognizer
      rec = newRecognizer
    } else {
      throw NSError(domain: "PoutineSpeech", code: 1, userInfo: [NSLocalizedDescriptionKey: "Speech recognizer is not available for locale \(locale.identifier)"])
    }
    guard rec.isAvailable else {
      throw NSError(domain: "PoutineSpeech", code: 2, userInfo: [NSLocalizedDescriptionKey: "Speech recognizer is not available for locale \(locale.identifier)"])
    }
    if requireOnDevice && !rec.supportsOnDeviceRecognition {
      throw NSError(domain: "PoutineSpeech", code: 3, userInfo: [NSLocalizedDescriptionKey: "On-device speech recognition is not available for locale \(locale.identifier)"])
    }

    let previousRequest = recognitionRequest
    let previousTask = recognitionTask
    recognitionRequest = nil
    recognitionTask = nil
    previousRequest?.endAudio()
    if finalizePrevious, let previousTask {
      // Let the ended request deliver its final instead of cancelling it.
      beginFinalizing(generation: previousGeneration, task: previousTask, segment: streamingSegment)
    } else {
      previousTask?.cancel()
    }
    streamingSegment = StreamingSegmentState(startedAt: ProcessInfo.processInfo.systemUptime)

    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    if requireOnDevice { request.requiresOnDeviceRecognition = true }
    recognitionRequest = request
    emitDebug("recognitionTask.start", details: ["sessionId": sessionId.uuidString, "generation": generation, "locale": locale.identifier, "requireOnDevice": requireOnDevice, "supportsOnDeviceRecognition": rec.supportsOnDeviceRecognition])

    recognitionTask = rec.recognitionTask(with: request) { [weak self] result, error in
      let text = result?.bestTranscription.formattedString
      let isFinal = result?.isFinal ?? false
      let confidence = Double(result?.bestTranscription.segments.last?.confidence ?? 0)
      let nsError = error as NSError?
      let errorDomain = nsError?.domain
      let errorCode = nsError?.code
      let errorMessage = error.map { $0.localizedDescription }
      DispatchQueue.main.async {
        self?.handleStreamingRecognitionUpdate(sessionId: sessionId, generation: generation, locale: locale, requireOnDevice: requireOnDevice, text: text, isFinal: isFinal, confidence: confidence, errorDomain: errorDomain, errorCode: errorCode, errorMessage: errorMessage)
      }
    }
  }

  private func handleStreamingRecognitionUpdate(sessionId: UUID, generation: Int, locale: Locale, requireOnDevice: Bool, text: String?, isFinal: Bool, confidence: Double, errorDomain: String?, errorCode: Int?, errorMessage: String?) {
    guard streamingSessionId == sessionId else { return }
    if finalizingSegments.isFinalizing(generation: generation) {
      handleFinalizingRecognitionUpdate(generation: generation, text: text, isFinal: isFinal, hadError: errorMessage != nil)
      return
    }
    guard streamingRecognitionGeneration == generation else { return }
    guard audioEngine?.isRunning == true else { return }
    if let text {
      if !text.isEmpty { streamingBackoff.recordRecognizedSpeech() }
      if isFinal {
        streamingSegment?.recordFinal()
      } else {
        streamingSegment?.recordPartial(text, at: ProcessInfo.processInfo.systemUptime)
      }
      emitTranscriptionResult(text: text, isFinal: isFinal, confidence: confidence)
      emitDebug("recognitionTask.result", details: ["sessionId": sessionId.uuidString, "generation": generation, "isFinal": isFinal, "textLength": text.count])
      if isFinal {
        scheduleStreamingRecognitionRestart(sessionId: sessionId, generation: generation, locale: locale, requireOnDevice: requireOnDevice, delay: streamingBackoff.baseDelay)
        return
      }
    }
    if let errorMessage, let errorDomain, let errorCode {
      let disposition = classifyStreamingSpeechError(domain: errorDomain, code: errorCode, message: errorMessage)
      let decision = streamingBackoff.decisionAfterError(disposition)
      emitDebug("recognitionTask.error", message: errorMessage, details: ["sessionId": sessionId.uuidString, "generation": generation, "domain": errorDomain, "code": errorCode, "fatal": decision == .stop, "failures": streamingBackoff.consecutiveFailures])
      switch decision {
      case .restart(let delay):
        notifyListeners("transcriptionError", data: ["message": errorMessage, "fatal": false])
        scheduleStreamingRecognitionRestart(sessionId: sessionId, generation: generation, locale: locale, requireOnDevice: requireOnDevice, delay: delay)
      case .stop:
        // Fatal (or failing over and over): stop instead of restarting
        // forever, and tell JS so the live transcript ends visibly.
        stopStreamingSessionFatally(message: disposition == .fatal ? errorMessage : "Speech recognition keeps failing: \(errorMessage)")
      }
    }
  }

  // MARK: Periodic finalization

  private func startStreamingFinalizationTimer(sessionId: UUID) {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.streamingSessionId == sessionId else { return }
      self.streamingFinalizationTimer?.invalidate()
      self.streamingFinalizationTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
        self?.finalizeStreamingSegmentIfDue(sessionId: sessionId)
      }
    }
  }

  private func stopStreamingFinalizationTimer() {
    let timer = streamingFinalizationTimer
    streamingFinalizationTimer = nil
    if Thread.isMainThread {
      timer?.invalidate()
    } else {
      DispatchQueue.main.async { timer?.invalidate() }
    }
  }

  private func finalizeStreamingSegmentIfDue(sessionId: UUID) {
    guard streamingSessionId == sessionId, audioEngine?.isRunning == true else { return }
    guard let segment = streamingSegment, let config = streamingConfig else { return }
    guard segment.shouldFinalize(at: ProcessInfo.processInfo.systemUptime, policy: streamingFinalizationPolicy) else { return }
    emitDebug("recognitionTask.rotate", details: ["sessionId": sessionId.uuidString, "generation": streamingRecognitionGeneration])
    streamingRestartWorkItem?.cancel()
    streamingRestartWorkItem = nil
    do {
      // Start the next request first (the tap feeds it immediately), then
      // let the ended request finalize: no audio gap, and its text becomes a
      // committed final instead of an in-memory partial.
      try startStreamingRecognitionTask(sessionId: sessionId, locale: config.locale, requireOnDevice: config.requireOnDevice, finalizePrevious: true)
    } catch {
      stopStreamingSessionFatally(message: error.localizedDescription)
    }
  }

  private func beginFinalizing(generation: Int, task: SFSpeechRecognitionTask, segment: StreamingSegmentState?) {
    finalizingSegments.begin(generation: generation, segment: segment ?? StreamingSegmentState(startedAt: ProcessInfo.processInfo.systemUptime))
    let timeout = DispatchWorkItem { [weak self] in
      self?.finishFinalizing(generation: generation, finalText: nil)
    }
    finalizingTasks[generation] = (task, timeout)
    DispatchQueue.main.asyncAfter(deadline: .now() + streamingFinalizationPolicy.finalResultTimeout, execute: timeout)
  }

  private func handleFinalizingRecognitionUpdate(generation: Int, text: String?, isFinal: Bool, hadError: Bool) {
    if let text {
      if isFinal {
        finishFinalizing(generation: generation, finalText: text)
        return
      }
      finalizingSegments.recordPartial(generation: generation, text: text, at: ProcessInfo.processInfo.systemUptime)
    }
    if hadError {
      finishFinalizing(generation: generation, finalText: nil)
    }
  }

  private func finishFinalizing(generation: Int, finalText: String?) {
    guard finalizingSegments.isFinalizing(generation: generation) else { return }
    let fallback = finalizingSegments.finish(generation: generation, finalText: finalText)
    if let entry = finalizingTasks.removeValue(forKey: generation) {
      entry.timeout.cancel()
      entry.task.cancel()
    }
    let delivered = fallback ?? finalText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    emitDebug("recognitionTask.finalized", details: ["generation": generation, "usedFallback": fallback != nil, "textLength": delivered.count])
    if !delivered.isEmpty {
      emitTranscriptionResult(text: delivered, isFinal: true, confidence: 0)
    }
    completeGracefulStreamingStopIfReady()
  }

  private func stopStreamingSessionFatally(message: String) {
    emitDebug("recognitionTask.fatal", message: message, details: ["sessionId": streamingSessionId.uuidString])
    stopCurrentSession()
    releaseMicrophone()
    notifyListeners("transcriptionError", data: ["message": message, "fatal": true])
  }

  private func scheduleStreamingRecognitionRestart(sessionId: UUID, generation: Int, locale: Locale, requireOnDevice: Bool, delay: TimeInterval) {
    guard streamingSessionId == sessionId else { return }
    guard streamingRecognitionGeneration == generation else { return }
    streamingRestartWorkItem?.cancel()
    emitDebug("recognitionTask.restartScheduled", details: ["sessionId": sessionId.uuidString, "generation": generation])
    let workItem = DispatchWorkItem { [weak self] in
      guard let self else { return }
      guard self.streamingSessionId == sessionId, self.audioEngine?.isRunning == true else { return }
      guard self.streamingRecognitionGeneration == generation else { return }
      do {
        self.emitDebug("recognitionTask.restart", details: ["sessionId": sessionId.uuidString, "generation": generation])
        try self.startStreamingRecognitionTask(sessionId: sessionId, locale: locale, requireOnDevice: requireOnDevice)
      } catch {
        self.stopStreamingSessionFatally(message: error.localizedDescription)
      }
    }
    streamingRestartWorkItem = workItem
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: workItem)
  }

  private func stopRecordingSession(deleteFile: Bool) {
    stopAudioLevelMetering()
    stopRecordingLifecycleObservation()
    audioRecorder?.stop()
    audioRecorder = nil
    if deleteFile, let url = audioRecordingURL {
      _ = SurfacedMobileFailure.optional("plugin.poutine_speech_plugin.remove_1226", absentIfMissing: true, { try FileManager.default.removeItem(at: url) })
    }
    audioRecordingURL = nil
  }

  private func finishRecordingSession() {
    stopAudioLevelMetering()
    stopRecordingLifecycleObservation()
    audioRecorder?.stop()
    audioRecorder = nil
    deactivateAudioSession(notifyingOthers: true)
    releaseMicrophone()
  }

  private func deactivateAudioSessionIfSafe() {
    guard audioRecorder == nil else { return }
    deactivateAudioSession(notifyingOthers: true)
  }

  private func isRecoverableEmptySpeechRecognitionError(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.localizedDescription.localizedCaseInsensitiveContains("Failed to initialize recognizer") {
      return true
    }
    if nsError.domain == "kAFAssistantErrorDomain", [1101, 1107, 1110].contains(nsError.code) {
      return true
    }
    return false
  }

  private func startAudioLevelMetering() {
    stopAudioLevelMetering()
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      guard self.audioRecorder != nil else { return }
      self.audioLevelTimer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { [weak self] _ in
        guard let self, let recorder = self.audioRecorder else { return }
        recorder.updateMeters()
        let averagePower = recorder.averagePower(forChannel: 0)
        let peakPower = recorder.peakPower(forChannel: 0)
        self.notifyAudioLevel(averagePower: averagePower, peakPower: peakPower)
      }
    }
  }

  private func stopAudioLevelMetering() {
    audioLevelTimer?.invalidate()
    audioLevelTimer = nil
    notifyListeners("audioLevel", data: ["level": 0])
  }

  private func notifyAudioLevel(averagePower: Float, peakPower: Float) {
    let normalized = normalizedAudioLevel(averagePower)
    notifyListeners("audioLevel", data: [
      "level": Double(normalized),
      "averagePower": Double(averagePower),
      "peakPower": Double(peakPower),
    ])
  }

  private func audioLevelData(buffer: AVAudioPCMBuffer) -> (averagePower: Float, peakPower: Float) {
    guard let channelData = buffer.floatChannelData?[0] else { return (-80, -80) }
    let frameLength = Int(buffer.frameLength)
    guard frameLength > 0 else { return (-80, -80) }
    var sum: Float = 0
    var peak: Float = 0
    for index in 0..<frameLength {
      let sample = channelData[index]
      sum += sample * sample
      peak = max(peak, abs(sample))
    }
    let rms = sqrt(sum / Float(frameLength))
    let averagePower = rms > 0 ? 20 * log10(rms) : -80
    let peakPower = peak > 0 ? 20 * log10(peak) : -80
    return (averagePower, peakPower)
  }

  private func normalizedAudioLevel(_ power: Float) -> Float {
    guard power.isFinite else { return 0 }
    let clamped = min(0, max(-60, power))
    return pow(10, clamped / 40)
  }

  private func emitDebug(_ event: String, message: String? = nil, details: [String: Any] = [:]) {
    var fields = nativeLogFields(details)
    if message != nil {
      fields["hasMessage"] = .bool(true)
    }
    Self.logger.debug(nativeSpeechEventId(event), PoutineNativeLogDetails.safe(fields))
  }

  private func nativeSpeechEventId(_ event: String) -> String {
    let parts = event.split(separator: ".").map { part in
      part.reduce(into: "") { result, character in
        if character.isUppercase {
          if !result.isEmpty { result.append("_") }
          result.append(character.lowercased())
        } else if character.isLetter || character.isNumber {
          result.append(character.lowercased())
        } else {
          result.append("_")
        }
      }
    }
    return "native.speech." + parts.filter { !$0.isEmpty }.joined(separator: ".")
  }

  private func nativeLogFields(_ details: [String: Any]) -> [String: PoutineNativeLogValue] {
    details.reduce(into: [:]) { fields, item in
      guard let value = nativeLogValue(item.value) else { return }
      fields[item.key] = value
    }
  }

  private func nativeLogValue(_ value: Any) -> PoutineNativeLogValue? {
    switch value {
    case let string as String:
      return .string(string)
    case let int as Int:
      return .int(int)
    case let double as Double:
      return .double(double)
    case let float as Float:
      return .double(Double(float))
    case let bool as Bool:
      return .bool(bool)
    default:
      return .string(String(describing: type(of: value)))
    }
  }
}

extension SFSpeechRecognizerAuthorizationStatus {
  var statusString: String {
    switch self {
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .authorized: return "authorized"
    @unknown default: return "notDetermined"
    }
  }
}

extension AVAuthorizationStatus {
  var permissionString: String {
    switch self {
    case .notDetermined: return "notDetermined"
    case .restricted: return "restricted"
    case .denied: return "denied"
    case .authorized: return "granted"
    @unknown default: return "notDetermined"
    }
  }
}
