import OSLog
import PoutineLogging

/// Unified-logging backend. The platform edge calls `install()` once at process start (SYNC-5).
public struct PoutineOSLogBackend: PoutineLogBackend {
  public init() {}

  public func write(subsystem: String, category: String, level: PoutineNativeLogLevel, event: String, details: String) {
    let logger = Logger(subsystem: subsystem, category: category)
    switch level {
    case .debug:
      logger.debug("\(event, privacy: .public) \(details, privacy: .private)")
    case .info:
      logger.info("\(event, privacy: .public) \(details, privacy: .private)")
    case .warn:
      logger.warning("\(event, privacy: .public) \(details, privacy: .private)")
    case .error:
      logger.error("\(event, privacy: .public) \(details, privacy: .private)")
    }
  }
}

public enum PoutineOSLog {
  public static func install() {
    PoutineLogBackends.shared.install(PoutineOSLogBackend())
  }
}
