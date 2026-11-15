import Foundation

public enum MLXDownloadEvent: Equatable, Sendable {
  case succeeded
  case failed(String)
  case cancelled
}

/// What a download's success, failure, or cancel may publish. A cancel (including a
/// success that loses the race with cancel) never sets `markInstalled`. A cancel or
/// failure publishes `installed` only when a complete install remains. A first
/// download that did not finish publishes `notInstalled` and deletes the partial
/// Hub tree.
public struct MLXDownloadResolution: Equatable, Sendable {
  /// `installed` or `notInstalled`. Nil when a late success after cancel is ignored.
  public var state: String?
  public var errorMessage: String?
  public var markInstalled: Bool
  /// True when the partial `models--` tree should be removed. Never set while a
  /// complete install remains.
  public var deletePartialCache: Bool

  public static func resolve(_ event: MLXDownloadEvent, completeInstallRemains: Bool) -> MLXDownloadResolution {
    switch event {
    case .succeeded:
      return MLXDownloadResolution(state: "installed", errorMessage: nil, markInstalled: true, deletePartialCache: false)
    case .cancelled:
      if completeInstallRemains {
        return MLXDownloadResolution(state: "installed", errorMessage: nil, markInstalled: false, deletePartialCache: false)
      }
      return MLXDownloadResolution(state: "notInstalled", errorMessage: nil, markInstalled: false, deletePartialCache: true)
    case .failed(let message):
      if completeInstallRemains {
        return MLXDownloadResolution(state: "installed", errorMessage: message, markInstalled: false, deletePartialCache: false)
      }
      return MLXDownloadResolution(state: "notInstalled", errorMessage: message, markInstalled: false, deletePartialCache: true)
    }
  }

  /// The download finished after cancel. Do not publish and do not call `markInstalled`.
  public static func lateSuccessAfterCancel() -> MLXDownloadResolution {
    MLXDownloadResolution(state: nil, errorMessage: nil, markInstalled: false, deletePartialCache: false)
  }
}
