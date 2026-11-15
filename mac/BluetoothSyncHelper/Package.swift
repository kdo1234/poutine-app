// swift-tools-version: 6.3

import PackageDescription

let package = Package(
  name: "PoutineBluetoothSyncHelper",
  // Rule (E2): macOS 26 minimum (SpeechAnalyzer, no pre-26 fallbacks).
  platforms: [
    .macOS(.v26),
  ],
  products: [
    .executable(name: "PoutineLanSyncHelper", targets: ["PoutineLanSyncHelper"]),
    .executable(name: "PoutineSpeechHelper", targets: ["PoutineSpeechHelper"]),
    .library(name: "PoutineSpeechHelperCore", targets: ["PoutineSpeechHelperCore"]),
    .library(name: "PoutineBluetoothSyncHelperCore", targets: ["PoutineBluetoothSyncHelperCore"]),
  ],
  dependencies: [
    .package(path: "../../swift/PoutineSyncCore"),
    .package(path: "../../swift/PoutineGitCore"),
    .package(path: "../../swift/PoutineFileProtection"),
    .package(path: "../../ios/PoutineSpeechCore"),
  ],
  targets: [
    .target(
      name: "PoutineBluetoothSyncHelperCore",
      dependencies: [
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineLanApple", package: "PoutineSyncCore"),
        .product(name: "PoutineKeychainApple", package: "PoutineSyncCore"),
        .product(name: "PoutinePairingQRApple", package: "PoutineSyncCore"),
        .product(name: "PoutineLoggingOSLog", package: "PoutineSyncCore"),
        .product(name: "PoutineVaultPathApple", package: "PoutineSyncCore"),
        .product(name: "PoutineGitCore", package: "PoutineGitCore"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
        // The merge engine's JavaScriptCore runtime, injected here at the platform edge (SYNC-5).
        .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore"),
      ]
    ),
    .executableTarget(
      name: "PoutineLanSyncHelper",
      dependencies: ["PoutineBluetoothSyncHelperCore"],
      exclude: ["Info.plist"],
      // Embed an Info.plist into the CLI binary so macOS reads NSLocalNetworkUsageDescription
      // + NSBonjourServices and registers/prompts the helper for Local Network access
      // (otherwise its outbound LAN connections are silently denied — "Timed out reaching
      // the sync peer"). Path is relative to this package directory.
      linkerSettings: [
        .unsafeFlags([
          "-Xlinker", "-sectcreate",
          "-Xlinker", "__TEXT",
          "-Xlinker", "__info_plist",
          "-Xlinker", "Sources/PoutineLanSyncHelper/Info.plist",
        ]),
      ]
    ),
    // Long-running speech helper (E2): SpeechAnalyzer fed 16 kHz PCM from the
    // renderer over stdio. Signed once at build time (scripts/build-speech-helper.mjs),
    // never per call.
    .target(
      name: "PoutineSpeechHelperCore",
      dependencies: [
        .product(name: "PoutineSpeechCore", package: "PoutineSpeechCore"),
        .product(name: "PoutineSpeechAnalyzer", package: "PoutineSpeechCore"),
        // E3: Apple Foundation Models, served by the same long-running helper.
        .product(name: "PoutineFoundationModels", package: "PoutineSpeechCore"),
        // D11: Apple Vision text of a chat attachment, the recognizer the iOS paper editors use.
        .product(name: "PoutineTextRecognition", package: "PoutineSpeechCore"),
        .product(name: "PoutineLogging", package: "PoutineSyncCore"),
      ]
    ),
    .executableTarget(
      name: "PoutineSpeechHelper",
      dependencies: ["PoutineSpeechHelperCore"],
      linkerSettings: [
        .unsafeFlags([
          "-Xlinker",
          "-sectcreate",
          "-Xlinker",
          "__TEXT",
          "-Xlinker",
          "__info_plist",
          "-Xlinker",
          "Support/PoutineSpeechHelper-Info.plist",
        ]),
      ]
    ),
    .testTarget(
      name: "PoutineSpeechHelperTests",
      // The helper executable is a dependency so `swift test` builds it for
      // the process-level protocol test.
      dependencies: [
        "PoutineSpeechHelperCore",
        "PoutineSpeechHelper",
        .product(name: "PoutineTestSkip", package: "PoutineGitCore"),
        .product(name: "PoutineFoundationModels", package: "PoutineSpeechCore"),
        .product(name: "PoutineSpeechAnalyzer", package: "PoutineSpeechCore"),
      ]
    ),
    .testTarget(
      name: "PoutineBluetoothSyncHelperTests",
      // The helper executable is a dependency so `swift test` builds it next to
      // the test bundle for the process-level E2E (HelperProcessE2ETests).
      dependencies: [
        "PoutineBluetoothSyncHelperCore",
        "PoutineLanSyncHelper",
        .product(name: "PoutineTestSkip", package: "PoutineGitCore"),
        .product(name: "PoutineLanApple", package: "PoutineSyncCore"),
        .product(name: "PoutineKeychainApple", package: "PoutineSyncCore"),
        .product(name: "PoutinePairingQRApple", package: "PoutineSyncCore"),
        .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore"),
        .product(name: "PoutineChaosTestSupport", package: "PoutineGitCore"),
      ]
    ),
  ]
)
