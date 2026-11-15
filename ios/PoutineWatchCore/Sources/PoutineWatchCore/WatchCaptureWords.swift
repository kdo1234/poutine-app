import PoutinePermissionWords

/// The Watch's words that are not its own: the Watch app links only this package, so the
/// shared permission words reach it here.
public enum WatchCaptureWords {
  /// The recorder's message when the microphone is off (the same words as the iPhone's capture).
  public static var microphoneDenied: String { PermissionWords.captureMicrophoneDenied }
}
