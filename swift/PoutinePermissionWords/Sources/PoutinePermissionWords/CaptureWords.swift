import Foundation

public extension PermissionWords {
  /// What a capture says when the microphone is off: the owner's words, then the way out (typing).
  /// The iPhone outbox and the Watch recorder both read it, so it is worded once.
  static var captureMicrophoneDenied: String {
    "\(deniedMessage(.microphone)) \(captureTypeInstead)"
  }
}
