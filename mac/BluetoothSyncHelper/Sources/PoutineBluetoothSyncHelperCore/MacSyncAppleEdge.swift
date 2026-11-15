import PoutineLanApple
import PoutineLoggingOSLog
import PoutineVaultPathApple

/// Installs the Apple implementations of the shared log and vault-path seams (SYNC-5).
public enum MacSyncAppleEdge {
  public static func install() {
    PoutineOSLog.install()
    DarwinVaultPathPosix.install()
  }
}
