import Foundation

/// The LAN sync background tasks (Info.plist `BGTaskSchedulerPermittedIdentifiers`) and their
/// once-per-process registration. The registrar is injected (`BGTaskScheduler.shared.register`
/// on device) so the once rule is testable off-device.
// isolation: register is written once in init and never mutated; it is not Sendable because it closes over BGTaskScheduler.
public final class LanSyncBackgroundTaskRegistration: @unchecked Sendable {
  /// BGProcessingTask: long but rare (iOS runs it at its discretion, often on power).
  public static let processingTaskIdentifier = "app.poutine.lan-sync.refresh"
  /// BGAppRefreshTask: short (~30 s) but scheduled far more often — catches up with a
  /// nearby Mac between launches.
  public static let appRefreshTaskIdentifier = "app.poutine.lan-sync.app-refresh"
  public static let identifiers = [processingTaskIdentifier, appRefreshTaskIdentifier]

  private let once = OncePerProcess()
  private let register: (String) -> Bool

  /// `register` registers one identifier's launch handler and returns whether the system accepted it.
  public init(register: @escaping (String) -> Bool) {
    self.register = register
  }

  public var isRegistered: Bool { once.hasRun }

  /// Registers every identifier the first time; later calls do nothing. Returns the
  /// identifiers this call registered (empty after the first call).
  @discardableResult
  public func registerOnce() -> [String] {
    var registered: [String] = []
    once.run {
      for identifier in Self.identifiers where register(identifier) { registered.append(identifier) }
    }
    return registered
  }
}
