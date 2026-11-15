import Foundation
import PoutinePermissionWords

/// User-facing permission errors, in the words of src/domain/permissions.ts (both read
/// shared/permission-words.json). Each names the missing permission and where to fix it;
/// the code (matching the engine `SpeechErrorCode`) lets JS offer an "Open Settings" action.
public enum SpeechPermissionMessages {
  public enum Permission: String, Equatable, Sendable {
    case microphone
    case speech
  }

  public static let microphoneCode = PermissionWords.Kind.microphone.code
  public static let speechCode = PermissionWords.Kind.speech.code

  public static let microphoneDenied = PermissionWords.deniedMessage(.microphone)
  public static let speechDenied = PermissionWords.deniedMessage(.speech)

  /// The first missing permission. SpeechAnalyzer needs only the microphone;
  /// the SFSpeech fallback also needs Speech Recognition.
  public static func missing(microphone: Bool, speech: Bool, speechRequired: Bool) -> Permission? {
    if !microphone { return .microphone }
    if speechRequired && !speech { return .speech }
    return nil
  }
}
