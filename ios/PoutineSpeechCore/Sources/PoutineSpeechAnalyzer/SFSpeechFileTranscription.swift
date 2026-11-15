import Foundation
import Speech
import os
import PoutineSpeechCore

/// One SFSpeech pass over a file already on disk. The same request the recorded
/// dictation path uses: on-device when asked, no partials, one result or one error.
public enum SFSpeechFileTranscription {
  public static func transcribe(url: URL, locale: Locale, requireOnDevice: Bool) async throws -> String {
    guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
      throw SpeechFileTranscriptionRefusal(SpeechPermissionMessages.speechDenied)
    }
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else {
      throw SpeechFileTranscriptionRefusal("Speech recognizer is not available for locale \(locale.identifier).")
    }
    recognizer.defaultTaskHint = .dictation
    let request = SFSpeechURLRecognitionRequest(url: url)
    request.shouldReportPartialResults = false
    request.addsPunctuation = true
    if requireOnDevice { request.requiresOnDeviceRecognition = true }
    let task = TaskBox()
    return try await withSpeechFileDeadline { (finish: @escaping @Sendable (Result<String, Error>) -> Void) in
      let started = recognizer.recognitionTask(with: request) { result, error in
        if let result, result.isFinal {
          finish(.success(result.bestTranscription.formattedString))
        } else if let error {
          finish(.failure(error))
        }
      }
      task.store(started)
      return { task.cancel() }
    }
  }
}

private final class TaskBox: Sendable {
  // isolation: SFSpeechRecognitionTask is not Sendable; every read and write holds `current`.
  private let current = OSAllocatedUnfairLock<SFSpeechRecognitionTask?>(uncheckedState: nil)

  func store(_ task: SFSpeechRecognitionTask?) {
    current.withLockUnchecked { $0 = task }
  }

  func cancel() {
    current.withLockUnchecked { $0?.cancel(); $0 = nil }
  }
}
