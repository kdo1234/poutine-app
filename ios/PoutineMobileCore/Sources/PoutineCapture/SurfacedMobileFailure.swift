import Foundation
import PoutineSyncCore

/// Logs a mobile data-path failure through `PoutineNativeLogger` (CH11) and answers nil.
/// Call signatures stay. A missing file is absence only when `absentIfMissing` is set (READ-2).
public enum SurfacedMobileFailure {
  private static let logger = PoutineNativeLogger(category: "mobile")

  public static func log(_ event: String, _ error: Error, path: URL? = nil) {
    let fields: [String: PoutineNativeLogValue] = path.map { ["path": .pathToken($0)] } ?? [:]
    logger.exception(event, error, .safe(fields))
  }

  public static func optional<T>(_ event: String, absentIfMissing: Bool = false, path: URL? = nil, _ body: () throws -> T) -> T? {
    do { return try body() } catch { return failure(event, absentIfMissing, path, error) }
  }

  /// One optional, matching `try?` on an optional chain or a throwing Optional.
  public static func flattened<T>(_ event: String, absentIfMissing: Bool = false, path: URL? = nil, _ body: () throws -> T?) -> T? {
    do { return try body() } catch { return failure(event, absentIfMissing, path, error) }
  }

  private static func failure<T>(_ event: String, _ absentIfMissing: Bool, _ path: URL?, _ error: Error) -> T? {
    guard !absentIfMissing || !VaultMissingFile.matches(error) else { return nil }
    log(event, error, path: path)
    return nil
  }

  // The body stays on the caller's actor.
  public static nonisolated(nonsending) func optional<T>(_ event: String, absentIfMissing: Bool = false, path: URL? = nil, _ body: () async throws -> T) async -> T? {
    do { return try await body() } catch { return failure(event, absentIfMissing, path, error) }
  }

  public static nonisolated(nonsending) func flattened<T>(_ event: String, absentIfMissing: Bool = false, path: URL? = nil, _ body: () async throws -> T?) async -> T? {
    do { return try await body() } catch { return failure(event, absentIfMissing, path, error) }
  }
}
