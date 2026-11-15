// swift-tools-version: 6.3

import PackageDescription

let package = Package(
  name: "PoutineMobileCore",
  platforms: [
    .iOS("26.5"),
    .macOS(.v26),
  ],
  products: [
    .library(name: "PoutineMobileCore", targets: ["PoutineMobileCore"]),
    // Quick-capture core (no app-target dependency) (outbox, processing, rules) shared by
    // the app, its Share/widget/Safari extensions and the Watch app (Q1/Q2).
    .library(name: "PoutineCapture", targets: ["PoutineCapture"]),
    // iPhone side of the Apple Watch handoff (Q2): Watch captures into the capture outbox.
    .library(name: "PoutineWatchHandoff", targets: ["PoutineWatchHandoff"]),
  ],
  dependencies: [
    .package(path: "../../swift/PoutineSyncCore"),
    .package(path: "../../swift/PoutineGitCore"),
    .package(path: "../../swift/PoutineIndexCore"),
    .package(path: "../../swift/PoutineFileProtection"),
    .package(path: "../PoutineWatchCore"),
    .package(path: "../../swift/PoutinePermissionWords"),
    .package(path: "../../swift/PoutineRegistry"),
    .package(url: "https://github.com/ml-explore/mlx-swift-lm", from: "3.31.4"),
    // mlx-swift 0.31.5+ adds a "CudaBuild" build-tool plugin that xcodebuild /
    // `cap run` refuse to run until someone trusts it in Xcode; 0.31.4 is the
    // newest release mlx-swift-lm 3.31.4 accepts without it.
    .package(url: "https://github.com/ml-explore/mlx-swift", "0.31.4"..<"0.31.5"),
    .package(url: "https://github.com/huggingface/swift-huggingface", from: "0.9.0"),
    .package(url: "https://github.com/huggingface/swift-transformers", from: "1.3.0"),
  ],
  targets: [
    .target(
      name: "PoutineCapture",
      dependencies: [
        .product(name: "PoutinePermissionWords", package: "PoutinePermissionWords"),
        .product(name: "PoutineRegistry", package: "PoutineRegistry"),
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        // The runtime protocol only: the app injects JavaScriptCore for QuickAddReader.
        .product(name: "PoutineJSHost", package: "PoutineSyncCore"),
        .product(name: "PoutineVaultPathApple", package: "PoutineSyncCore"),
        .product(name: "PoutineShareStagingApple", package: "PoutineSyncCore"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
      ]
    ),
    .target(
      name: "PoutineWatchHandoff",
      dependencies: [
        "PoutineCapture",
        .product(name: "PoutineWatchCore", package: "PoutineWatchCore"),
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
      ]
    ),
    .target(
      name: "PoutineMobileCore",
      dependencies: [
        "PoutineCapture",
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineShareStagingApple", package: "PoutineSyncCore"),
        .product(name: "PoutineVaultPathApple", package: "PoutineSyncCore"),
        .product(name: "PoutineLanApple", package: "PoutineSyncCore"),
        .product(name: "PoutineGitCore", package: "PoutineGitCore"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
        .product(name: "PoutineIndexEngine", package: "PoutineIndexCore"),
        // The JavaScript runtime this platform edge injects into the merge engine and the
        // device index (SYNC-5).
        .product(name: "PoutineJSHost", package: "PoutineSyncCore"),
        .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore"),
        // Direct product use makes the mlx-swift version cap above binding for
        // packages that depend on PoutineMobileCore (SwiftPM ignores unused deps).
        .product(name: "MLX", package: "mlx-swift"),
        .product(name: "MLXLLM", package: "mlx-swift-lm"),
        .product(name: "MLXLMCommon", package: "mlx-swift-lm"),
        .product(name: "HuggingFace", package: "swift-huggingface"),
        .product(name: "Tokenizers", package: "swift-transformers"),
      ],
      // zlib gzips and gunzips vault backups (GitRepoArchiveStore).
      linkerSettings: [.linkedLibrary("z")]
    ),
    // A capture-processing "app launch" the chaos tests kill -9 at seeded points
    // (built by `swift test` because the test target depends on it).
    .executableTarget(
      name: "PoutineCaptureChaosWorker",
      dependencies: [
        "PoutineCapture",
        .product(name: "PoutineChaosTestSupport", package: "PoutineGitCore"),
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore"),
      ],
      path: "Tests/PoutineCaptureChaosWorker"
    ),
    .target(name: "PoutineMobileTestSupport", path: "Tests/PoutineMobileTestSupport"),
    .testTarget(name: "PoutineCaptureTests", dependencies: [
      "PoutineCapture",
      "PoutineCaptureChaosWorker",
      "PoutineMobileTestSupport",
      .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
      .product(name: "PoutineChaosTestSupport", package: "PoutineGitCore"),
      // QuickAddReader's tests run the bundled parser in JavaScriptCore, as the app does.
      .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore"),
    ]),
    .testTarget(
      name: "PoutineWatchHandoffTests",
      dependencies: [
        "PoutineWatchHandoff",
        "PoutineCapture",
        .product(name: "PoutineWatchCore", package: "PoutineWatchCore"),
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore"),
      ]
    ),
    .testTarget(name: "PoutineMobileCoreTests", dependencies: [
      "PoutineMobileCore",
      "PoutineMobileTestSupport",
      .product(name: "PoutineSQLite", package: "PoutineIndexCore"),
      .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
      .product(name: "PoutineLanApple", package: "PoutineSyncCore"),
      .product(name: "PoutineKeychainApple", package: "PoutineSyncCore"),
      .product(name: "PoutineSyncTestSupport", package: "PoutineSyncCore"),
    ]),
  ]
)
