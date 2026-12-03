// swift-tools-version: 6.3

import PackageDescription

#if os(Windows) || os(Linux)
// JavaScriptCore is the Apple adapter: elsewhere the tests run the JavaScript in Node (PoutineSyncTestSupport).
#if os(Windows)
// The sync core's file calls are installed by this library, linked into whatever uses them.
let indexHostTestDependencies: [Target.Dependency] = [.product(name: "PoutineVaultPathWindows", package: "PoutineSyncCore")]
#else
let indexHostTestDependencies: [Target.Dependency] = [.product(name: "PoutineVaultPathPosix", package: "PoutineSyncCore")]
#endif
let indexTestTargets: [Target] = [
  .testTarget(
    name: "PoutineIndexEngineTests",
    dependencies: ["PoutineIndexEngine", "PoutineSQLite", .product(name: "PoutineSyncTestSupport", package: "PoutineSyncCore")] + indexHostTestDependencies
  ),
]
#else
let indexTestTargets: [Target] = [
  .testTarget(
    name: "PoutineIndexEngineTests",
    dependencies: ["PoutineIndexEngine", "PoutineSQLite", .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore")]
  ),
]
#endif

/// The device index's native pieces (READ-6): SQLite (`PoutineSQLite`, the one target that names
/// the SQLite C API, over the vendored amalgamation `CSQLite`) and the index engine that runs
/// the TypeScript index code over it (`PoutineIndexEngine`) in the JavaScript runtime the
/// platform edge injects (SYNC-5: no Apple framework here; JavaScriptCore is
/// PoutineSyncCore's `PoutineJSHostJSC`). The iOS app's per-process owner (`DeviceIndexOwner`,
/// PoutineMobileCore) drives the engine.
let package = Package(
  name: "PoutineIndexCore",
  platforms: [
    .iOS("26.5"),
    .macOS(.v15),
  ],
  products: [
    .library(name: "PoutineSQLite", targets: ["PoutineSQLite"]),
    .library(name: "PoutineIndexEngine", targets: ["PoutineIndexEngine"]),
  ],
  dependencies: [
    .package(path: "../PoutineSyncCore"),
  ],
  targets: [
    // The vendored SQLite amalgamation (Sources/CSQLite/README.md): Electron's node:sqlite
    // version and options, every symbol prefixed `poutine_` so it never meets the system
    // libsqlite3 in the app process. Only PoutineSQLite uses it.
    .target(
      name: "CSQLite",
      exclude: ["sqlite3.c", "README.md", "sqlite-version.json"],
      sources: ["csqlite.c"]
    ),
    .target(name: "PoutineSQLite", dependencies: ["CSQLite"]),
    .testTarget(name: "PoutineSQLiteTests", dependencies: ["PoutineSQLite"]),
    // The TypeScript index code in a JavaScript runtime (PoutineJSHost) over PoutineSQLite (the generated bundle,
    // scripts/build-index-bundle.mjs), and the engine that owns the device index file: one
    // writer thread, a reader pool, the dispatcher, checkpoints, the versioned file.
    .target(
      name: "PoutineIndexEngine",
      dependencies: [
        "PoutineSQLite",
        .product(name: "PoutineJSHost", package: "PoutineSyncCore"),
        .product(name: "PoutineLogging", package: "PoutineSyncCore"),
      ]
    ),
  ] + indexTestTargets
)
