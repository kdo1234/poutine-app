import Foundation
import Network
import PoutineSyncCore

/// `NWError` is a transport failure in the framework-free sync error text (SYNC-5).
extension NWError: SyncTransportFailure {
  public var transportPosixCode: POSIXErrorCode? {
    guard case .posix(let code) = self else { return nil }
    return code
  }
}
