import Foundation

/// Host power reads. The only Swift use of `isLowPowerModeEnabled` (concern `power-owner`).
public enum PowerStateReader {
  public static var lowPowerMode: Bool {
    ProcessInfo.processInfo.isLowPowerModeEnabled
  }
}
