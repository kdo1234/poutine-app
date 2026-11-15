import Foundation

/// A data-path failure logged through `PoutineNativeLogger` (CH11). The caller keeps the nil it
/// already treated as "no value", so the function's signature stays. A missing file is absence,
/// not a failure, only when `absentIfMissing` is set (READ-2); every other error is logged.
public enum SurfacedSyncFailure {
  private static let logger = PoutineNativeLogger(category: "sync")

  public static func log(_ event: String, _ error: Error, path: URL? = nil) {
    var fields: [String: PoutineNativeLogValue] = [:]
    if let path { fields["path"] = .pathToken(path) }
    logger.exception(event, error, .safe(fields))
  }

  public static func optional<T>(_ event: String, absentIfMissing: Bool = false, path: URL? = nil, _ body: () throws -> T) -> T? {
    do {
      return try body()
    } catch {
      if absentIfMissing, VaultMissingFile.matches(error) { return nil }
      log(event, error, path: path)
      return nil
    }
  }

  // nonsending: the body runs on the caller's actor. A @concurrent hop would send a
  // self-isolated closure and Swift 6 rejects that.
  public static nonisolated(nonsending) func optional<T>(_ event: String, absentIfMissing: Bool = false, path: URL? = nil, _ body: () async throws -> T) async -> T? {
    do {
      return try await body()
    } catch {
      if absentIfMissing, VaultMissingFile.matches(error) { return nil }
      log(event, error, path: path)
      return nil
    }
  }
}
