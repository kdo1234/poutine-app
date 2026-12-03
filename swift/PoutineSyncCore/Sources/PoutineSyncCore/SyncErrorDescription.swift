import Foundation

/// W1: an error that states its sync failure class where it is defined, so the Mac helper and
/// iOS send the class (`errorClass`) and the renderer never reads it from the message text.
public protocol SyncErrorClassifying: Error {
  var syncErrorClass: SyncErrorClass { get }
}

/// A platform transport error (Apple `NWError`, made one by `PoutineLanApple`): a failure of the
/// connection, with its POSIX code when it has one. SYNC-5: the type states this itself, so this
/// file never imports Network and no process installs a mapping.
public protocol SyncTransportFailure: Error {
  var transportPosixCode: POSIXErrorCode? { get }
}

/// Produces a human-readable, FUNCTIONAL description of a sync error — never a raw
/// "POSIXErrorCode(rawValue: 89): Operation canceled" / transport-error struct dump.
///
/// Order: prefer an app-level error's own message (SyncProtocolError already has
/// good text), then map common OS / network failures (canceled, timed out,
/// connection reset, host unreachable, …) to plain language the user can act on,
/// and only fall back to a generic message — we never surface the underlying
/// errno or struct description to the user.
public enum SyncErrorDescription {
  /// W1: the class a failure event carries as `errorClass` (lan-sync-helper.json `errorClasses`).
  /// An error type states its own class (`SyncErrorClassifying`); a POSIX or platform transport
  /// failure is `transient`; anything else is `other`.
  public static func errorClass(_ error: Error) -> SyncErrorClass {
    if let classified = error as? SyncErrorClassifying { return classified.syncErrorClass }
    if posixCode(from: error) != nil || error is SyncTransportFailure { return .transient }
    return .other
  }

  public static func describe(_ error: Error) -> String {
    if let proto = error as? SyncProtocolError, let desc = proto.errorDescription, !desc.isEmpty {
      return desc
    }
    if let code = posixCode(from: error) {
      return describePosix(code)
    }
    if error is SyncTransportFailure {
      return "The sync connection failed. Make sure both devices are open and on the same network, then try again."
    }
    if let localized = error as? LocalizedError, let desc = localized.errorDescription, !desc.isEmpty {
      return desc
    }
    return "Sync failed due to an unexpected error."
  }

  /// Pull a POSIX errno out of a raw POSIXError, a platform transport error, or an
  /// NSPOSIXErrorDomain NSError.
  private static func posixCode(from error: Error) -> POSIXErrorCode? {
    if let posix = error as? POSIXError { return posix.code }
    if let code = (error as? SyncTransportFailure)?.transportPosixCode { return code }
    let nsError = error as NSError
    if nsError.domain == NSPOSIXErrorDomain, let code = POSIXErrorCode(rawValue: Int32(nsError.code)) {
      return code
    }
    return nil
  }

  private static func describePosix(_ code: POSIXErrorCode) -> String {
    // Windows POSIXErrorCode has no network errno cases (those are Winsock codes).
    // The Apple switch is unchanged.
    #if os(Windows)
    switch code {
    case .EPIPE:
      return "The connection to the other device dropped mid-sync. Try syncing again."
    default:
      return "The network connection failed during sync. Try again."
    }
    #else
    switch code {
    case .ECANCELED:
      return "The sync was canceled — the connection closed before it finished. Try syncing again."
    case .ETIMEDOUT:
      return "The sync timed out. Make sure the other device is open and on the same network, then try again."
    case .ECONNREFUSED:
      return "Couldn't connect to the other device. Make sure Poutine is open on it and on the same network."
    case .ECONNRESET, .ENOTCONN, .EPIPE:
      return "The connection to the other device dropped mid-sync. Try syncing again."
    case .EHOSTUNREACH, .ENETUNREACH, .EHOSTDOWN, .ENETDOWN:
      return "The other device is unreachable on the network right now."
    default:
      return "The network connection failed during sync. Try again."
    }
    #endif
  }
}
