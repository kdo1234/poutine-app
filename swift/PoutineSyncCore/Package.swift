// swift-tools-version: 6.3

import Foundation
import PackageDescription

/// The macOS-only test files (config/swift-test-platforms.json), which Linux and Windows do not compile.
func darwinOnlyTests(_ target: String) -> [String] {
  let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../config/swift-test-platforms.json").standardizedFileURL
  let parsed: Any
  do { parsed = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) } catch { fatalError("cannot read \(url.path): \(error)") }
  guard let table = parsed as? [String: Any],
    let entry = table[target] as? [String: Any], let files = entry["darwinOnly"] as? [String: String]
  else { fatalError("cannot read \(url.path) for \(target)") }
  return files.keys.sorted()
}

#if os(Windows)
// Win32 file calls for VaultPathContainment. The edge links this library;
// the first containment call runs poutine_install_vault_path_files.
let appleProducts: [Product] = [
  .library(name: "PoutineVaultPathWindows", targets: ["PoutineVaultPathWindows"]),
  .library(name: "PoutineSyncTestSupport", targets: ["PoutineSyncTestSupport"]),
]
let appleTargets: [Target] = [
  .target(name: "PoutineVaultPathWindows", dependencies: ["PoutineSyncCore"]),
  .target(name: "PoutineSyncTestSupport", dependencies: ["PoutineSyncCore", "PoutineJSHost", .product(name: "Crypto", package: "swift-crypto")], path: "Tests/PoutineSyncTestSupport"),
  .testTarget(
    name: "PoutineSyncCoreTests",
    dependencies: ["PoutineSyncCore", "PoutineJSHost", "PoutineVaultPathWindows", "PoutineSyncTestSupport"],
    exclude: darwinOnlyTests("PoutineSyncCoreTests")
  ),
]
#elseif os(Linux)
// POSIX file calls for VaultPathContainment. The edge calls VaultPathPosix.install().
let appleProducts: [Product] = [
  .library(name: "PoutineVaultPathPosix", targets: ["PoutineVaultPathPosix"]),
  .library(name: "PoutineSyncTestSupport", targets: ["PoutineSyncTestSupport"]),
]
let appleTargets: [Target] = [
  .target(name: "PoutineVaultPathPosix", dependencies: ["PoutineSyncCore"]),
  .target(name: "PoutineSyncTestSupport", dependencies: ["PoutineSyncCore", "PoutineJSHost", .product(name: "Crypto", package: "swift-crypto")], path: "Tests/PoutineSyncTestSupport"),
  .testTarget(
    name: "PoutineSyncCoreTests",
    dependencies: ["PoutineSyncCore", "PoutineJSHost", "PoutineVaultPathPosix", "PoutineSyncTestSupport"],
    exclude: darwinOnlyTests("PoutineSyncCoreTests")
  ),
]
#else
let appleProducts: [Product] = [
  .library(name: "PoutineJSHostJSC", targets: ["PoutineJSHostJSC"]),
  .library(name: "PoutineLanApple", targets: ["PoutineLanApple"]),
  .library(name: "PoutineKeychainApple", targets: ["PoutineKeychainApple"]),
  .library(name: "PoutinePairingQRApple", targets: ["PoutinePairingQRApple"]),
  .library(name: "PoutineLoggingOSLog", targets: ["PoutineLoggingOSLog"]),
  .library(name: "PoutineVaultPathPosix", targets: ["PoutineVaultPathPosix"]),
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
  // POSIX file calls for VaultPathContainment. The edge calls VaultPathPosix.install().
  .target(name: "PoutineVaultPathPosix", dependencies: ["PoutineSyncCore"]),
  // The Share extensions' staging of shared files (iOS and Mac, SM3): NSItemProvider, no sync code.
  .target(name: "PoutineShareStagingApple"),
  .target(name: "PoutineSyncTestSupport", dependencies: ["PoutineSyncCore", "PoutineJSHost", .product(name: "Crypto", package: "swift-crypto")], path: "Tests/PoutineSyncTestSupport"),
  .testTarget(
    name: "PoutineSyncCoreTests",
    dependencies: [
      "PoutineSyncCore",
      "PoutineJSHost",
      "PoutineJSHostJSC",
      "PoutineLanApple",
      "PoutineKeychainApple",
      "PoutinePairingQRApple",
      "PoutineVaultPathPosix",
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
