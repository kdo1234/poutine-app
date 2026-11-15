// swift-tools-version: 6.3

import PackageDescription

// Apple Watch quick capture (Q2). Free of heavy dependencies so it builds for watchOS
// (PoutineMobileCore pulls in MLX, which does not); it uses only the dependency-free
// PoutineLogging target of PoutineSyncCore. Holds the Watch's durable
// capture outbox, the recording auto-stop policy, the WatchConnectivity
// transfer coordinator and the wire format the iPhone decodes. The Watch
// records; the iPhone transcribes (SpeechAnalyzer) and deletes the audio.
let package = Package(
  name: "PoutineWatchCore",
  platforms: [
    .watchOS("26.0"),
    .iOS("26.5"),
    .macOS(.v26),
  ],
  products: [
    .library(name: "PoutineWatchCore", targets: ["PoutineWatchCore"]),
  ],
  // The native logging boundary only (docs/logging-architecture.md); not the sync core.
  dependencies: [
    .package(path: "../../swift/PoutineSyncCore"),
    .package(path: "../../swift/PoutineFileProtection"),
    .package(path: "../../swift/PoutinePermissionWords"),
  ],
  targets: [
    .target(name: "PoutineWatchCore", dependencies: [
      .product(name: "PoutineLogging", package: "PoutineSyncCore"),
      .product(name: "PoutineLoggingOSLog", package: "PoutineSyncCore"),
      .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
      .product(name: "PoutinePermissionWords", package: "PoutinePermissionWords"),
    ]),
    .testTarget(name: "PoutineWatchCoreTests", dependencies: ["PoutineWatchCore"]),
  ]
)
