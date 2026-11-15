// The native logging boundary (docs/logging-architecture.md) lives in its own target, which
// depends only on PoutineFileProtection (still not the sync core), so watchOS code
// (PoutineWatchCore, the Watch app) can use it too; every PoutineSyncCore client keeps
// seeing it through this re-export.
@_exported import PoutineLogging
