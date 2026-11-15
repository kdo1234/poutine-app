import AVFoundation
import CoreLocation
import Foundation
import os
import LocalAuthentication
import PoutineCapture
import Speech
import UserNotifications

/// The OS permissions Poutine asks for on iOS (Z13), named the way JS names them
/// (src/domain/permissions.ts): a denial rejects a plugin call with `code`, which JS shows as
/// the permission's notice with "Open Settings" (Poutine's page in Settings holds every switch).
public enum AppPermission: String, Sendable {
  case microphone
  case speech
  case camera
  case biometrics
  case localNetwork = "local-network"
  case bluetooth
  case notifications
  case location

  public var code: String { "permission-\(rawValue)" }

  /// The permission `error` says is denied, for a plugin's rejection code.
  public static func denied(by error: Error) -> AppPermission? {
    if let capture = error as? CaptureOutboxError, capture == .microphoneDenied { return .microphone }
    return (error as? PermissionDenyingError)?.deniedPermission
  }
}

/// An error that can mean a permission is off (the pairing scanner's "camera not allowed").
public protocol PermissionDenyingError: Error {
  var deniedPermission: AppPermission? { get }
}

/// The one place the iOS app asks the OS for a permission (concern `permission-owner`; the
/// Watch app, which can't link PoutineMobileCore, asks in WatchAudioRecorder). Each request asks
/// only while the user hasn't decided and returns whether the permission is granted.
public enum PermissionRequests {
  public static func microphone() async -> Bool {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return true
    case .denied: return false
    case .undetermined: return await AVAudioApplication.requestRecordPermission()
    @unknown default: return false
    }
  }

  public static func speechRecognition() async -> SFSpeechRecognizerAuthorizationStatus {
    guard SFSpeechRecognizer.authorizationStatus() == .notDetermined else { return SFSpeechRecognizer.authorizationStatus() }
    return await withCheckedContinuation { continuation in
      SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
    }
  }

  public static func camera() async -> Bool {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return true
    case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
    default: return false
    }
  }

  public static func notifications() async throws -> Bool {
    try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
  }

  /// Face ID turned off for Poutine in Settings: the device has it, but this app may not use it.
  public static func biometricsDenied(_ context: LAContext, error: NSError?) -> Bool {
    error?.code == LAError.biometryNotAvailable.rawValue && context.biometryType != .none
  }
}

/// Asks When In Use, then Always (region events relaunch the app in the background).
public final class CoreLocationPermissions: NSObject, LocationPermissionRequesting, CLLocationManagerDelegate, Sendable {
  public static let shared = CoreLocationPermissions()

  private struct State {
    var manager: CLLocationManager?
    var waiters: [CheckedContinuation<Void, Never>] = []
  }

  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  public var current: LocationAuthorization { Self.map(CLLocationManager().authorizationStatus) }

  public func requestAlways() async -> LocationAuthorization {
    if current == .notDetermined { await request { $0.requestWhenInUseAuthorization() } }
    if current == .whenInUse { await request(timeout: 30) { $0.requestAlwaysAuthorization() } }
    return current
  }

  private func request(timeout: TimeInterval = 120, _ ask: @escaping @MainActor (CLLocationManager) -> Void) async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      state.withLockUnchecked { $0.waiters.append(continuation) }
      Task { @MainActor in
        let manager = self.state.withLockUnchecked { s -> CLLocationManager in
          if let existing = s.manager { return existing }
          let created = CLLocationManager()
          s.manager = created
          return created
        }
        manager.delegate = self
        ask(manager)
      }
      Task {
        try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
        self.resumeAll()
      }
    }
  }

  public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    guard manager.authorizationStatus != .notDetermined else { return }
    resumeAll()
  }

  private func resumeAll() {
    let pending = state.withLockUnchecked { s -> [CheckedContinuation<Void, Never>] in
      defer { s.waiters = [] }
      return s.waiters
    }
    pending.forEach { $0.resume() }
  }

  public static func map(_ status: CLAuthorizationStatus) -> LocationAuthorization {
    switch status {
    case .authorizedAlways: .always
    case .authorizedWhenInUse: .whenInUse
    case .denied, .restricted: .denied
    default: .notDetermined
    }
  }
}
