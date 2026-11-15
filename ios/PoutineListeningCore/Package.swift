// swift-tools-version: 6.3

import PackageDescription

// Learn listening mode (docs/learn/listening-mode-design.md, slice D): the
// pure playback core of the iOS ListeningPlayer plugin. Decodes the
// `ListeningProgram` JSON (src/learn/listening/types.ts), runs the playback /
// quiz state machine, keeps the persisted event log the JS bridge drains, and
// owns the Watch → iPhone `ListeningCommand` wire format. It depends only on
// the dependency-free PoutineFileProtection, so it builds for watchOS (the
// Watch Listening screen, slice E) and its tests run on the Mac with
// `swift test`. The AVFoundation / MediaPlayer side lives
// in ios/PoutinePlugins (PoutineListeningPlayerPlugin).
let package = Package(
  name: "PoutineListeningCore",
  platforms: [
    .iOS("26.5"),
    .watchOS("26.0"),
    .macOS(.v26),
  ],
  products: [
    .library(name: "PoutineListeningCore", targets: ["PoutineListeningCore"]),
  ],
  dependencies: [
    .package(path: "../../swift/PoutineFileProtection"),
  ],
  targets: [
    .target(name: "PoutineListeningCore", dependencies: [
      .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
    ]),
    .testTarget(name: "PoutineListeningCoreTests", dependencies: ["PoutineListeningCore"]),
  ]
)
