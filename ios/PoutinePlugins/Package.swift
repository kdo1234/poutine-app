// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "PoutinePlugins",
  platforms: [.iOS("26.5"), .macOS("26.0")],
  products: [
    .library(name: "PoutinePlugins", targets: ["PoutinePlugins"])
  ],
  dependencies: [
    .package(path: "../PoutineMobileCore"),
    .package(path: "../PoutineSpeechCore"),
    .package(path: "../PoutineListeningCore"),
    .package(path: "../../swift/PoutineSyncCore"),
    .package(path: "../../swift/PoutineGitCore"),
    .package(path: "../../swift/PoutineFileProtection"),
    .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.5.3"),
  ],
  targets: [
    .target(
      name: "PoutinePlugins",
      dependencies: [
        .product(name: "PoutineMobileCore", package: "PoutineMobileCore"),
        .product(name: "PoutineCapture", package: "PoutineMobileCore"),
        .product(name: "PoutineSpeechCore", package: "PoutineSpeechCore"),
        .product(name: "PoutineSpeechAnalyzer", package: "PoutineSpeechCore"),
        .product(name: "PoutineFoundationModels", package: "PoutineSpeechCore"),
        .product(name: "PoutineTextRecognition", package: "PoutineSpeechCore"),
        .product(name: "PoutineListeningCore", package: "PoutineListeningCore"),
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineLanApple", package: "PoutineSyncCore"),
        .product(name: "PoutineKeychainApple", package: "PoutineSyncCore"),
        .product(name: "PoutinePairingQRApple", package: "PoutineSyncCore"),
        .product(name: "PoutineLoggingOSLog", package: "PoutineSyncCore"),
        .product(name: "PoutineVaultPathPosix", package: "PoutineSyncCore"),
        .product(name: "PoutineGitCore", package: "PoutineGitCore"),
        .product(name: "PoutineGitRestoreApple", package: "PoutineGitCore"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
        .product(name: "Capacitor", package: "capacitor-swift-pm"),
        .product(name: "Cordova", package: "capacitor-swift-pm"),
      ],
      linkerSettings: [
        .linkedLibrary("z")
      ]
    )
  ]
)
