// swift-tools-version: 6.3

import PackageDescription

#if os(Windows)
let appleProducts: [Product] = []
let appleTargets: [Target] = []
#else
let appleProducts: [Product] = [
  .library(name: "PoutineJSHostJSC", targets: ["PoutineJSHostJSC"]),
  .library(name: "PoutineLanApple", targets: ["PoutineLanApple"]),
  .library(name: "PoutineKeychainApple", targets: ["PoutineKeychainApple"]),
  .library(name: "PoutinePairingQRApple", targets: ["PoutinePairingQRApple"]),
  .library(name: "PoutineLoggingOSLog", targets: ["PoutineLoggingOSLog"]),
  .library(name: "PoutineVaultPathApple", targets: ["PoutineVaultPathApple"]),
  .library(name: "PoutineShareStagingApple", targets: ["PoutineShareStagingApple"]),
  // Test support shared with PoutineMobileCore's tests (the pull-lock writer). No app target links it.
  .library(name: "PoutineSyncTestSupport", targets: ["PoutineSyncTestSupport"]),
]
let appleTargets: [Target] = [
  .target(name: "PoutineJSHostJSC", dependencies: ["PoutineJSHost", "PoutineLogging"]),
  .target(
    name: "PoutineLanApple",
    dependencies: [
      "PoutineSyncCore",
      .product(name: "Crypto", package: "swift-crypto"),
      .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
    ]
  ),
  .target(
    name: "PoutineKeychainApple",
    dependencies: [
      "PoutineSyncCore",
      .product(name: "Crypto", package: "swift-crypto"),
    ]
  ),
  .target(name: "PoutinePairingQRApple", dependencies: ["PoutineSyncCore"]),
  .target(name: "PoutineLoggingOSLog", dependencies: ["PoutineLogging"]),
  // POSIX file calls for VaultPathContainment. The edge calls DarwinVaultPathPosix.install().
  .target(name: "PoutineVaultPathApple", dependencies: ["PoutineSyncCore"]),
  // The Share extensions' staging of shared files (iOS and Mac, SM3): NSItemProvider, no sync code.
  .target(name: "PoutineShareStagingApple"),
  .target(name: "PoutineSyncTestSupport", dependencies: ["PoutineSyncCore", .product(name: "Crypto", package: "swift-crypto")], path: "Tests/PoutineSyncTestSupport"),
  .testTarget(
    name: "PoutineSyncCoreTests",
    dependencies: [
      "PoutineSyncCore",
      "PoutineJSHost",
      "PoutineJSHostJSC",
      "PoutineLanApple",
      "PoutineKeychainApple",
      "PoutinePairingQRApple",
      "PoutineVaultPathApple",
      "PoutineShareStagingApple",
      "PoutineSyncTestSupport",
    ]
  ),
]
#endif

let package = Package(
  name: "PoutineSyncCore",
  platforms: [
    .iOS("26.5"),
    .macOS(.v15),
    // PoutineLogging depends only on PoutineFileProtection, still not the sync core
    // (PoutineWatchCore builds that pair for watchOS).
    .watchOS("26.0"),
  ],
  products: [
    .library(name: "PoutineSyncCore", targets: ["PoutineSyncCore"]),
    // The native logger alone (PoutineNativeLogger), for targets that can't take the whole
    // sync core (the Watch). PoutineSyncCore re-exports it.
    .library(name: "PoutineLogging", targets: ["PoutineLogging"]),
    // The JavaScript runtime interface of the bundled TypeScript engines (the merge engine,
    // PoutineGitCore; the device index, PoutineIndexCore): no platform framework (SYNC-5).
    .library(name: "PoutineJSHost", targets: ["PoutineJSHost"]),
  ] + appleProducts,
  dependencies: [
    .package(path: "../PoutinePermissionWords"),
    .package(path: "../PoutineRegistry"),
    .package(path: "../PoutineFileProtection"),
    // `from` stops before the next major, so a 3.x floor would force the app off 4.5.0 (SYNC-5).
    .package(url: "https://github.com/apple/swift-crypto.git", from: "4.5.0"),
  ],
  targets: [
    .target(
      name: "PoutineLogging",
      dependencies: [
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
      ]
    ),
    .target(
      name: "PoutineSyncCore",
      dependencies: [
        "PoutineLogging",
        "PoutineJSHost",
        .product(name: "PoutinePermissionWords", package: "PoutinePermissionWords"),
        .product(name: "PoutineRegistry", package: "PoutineRegistry"),
        .product(name: "Crypto", package: "swift-crypto"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
      ]
    ),
    .target(name: "PoutineJSHost"),
  ] + appleTargets
)
