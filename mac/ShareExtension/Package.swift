// swift-tools-version: 6.0

import PackageDescription

let package = Package(
  name: "PoutineShareExtension",
  platforms: [
    .macOS(.v15),
  ],
  products: [
    // An app extension's executable is a Mach-O executable (codesign embeds entitlements only in one, never in a
    // library) whose entry point is Foundation's NSExtensionMain, as Xcode links an .appex.
    .executable(name: "PoutineShareExtension", targets: ["PoutineShareExtension"]),
  ],
  dependencies: [
    .package(path: "../../swift/PoutineSyncCore"),
    .package(path: "../../swift/PoutineFileProtection"),
  ],
  targets: [
    .executableTarget(
      name: "PoutineShareExtension",
      dependencies: [
        .product(name: "PoutineLogging", package: "PoutineSyncCore"),
        .product(name: "PoutineLoggingOSLog", package: "PoutineSyncCore"),
        .product(name: "PoutineShareStagingApple", package: "PoutineSyncCore"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
      ],
      path: ".",
      exclude: [
        "Info.plist",
        "PoutineShareExtension.entitlements",
      ],
      sources: ["PoutineShareExtension.swift"],
      swiftSettings: [
        .unsafeFlags(["-application-extension"]),
      ],
      linkerSettings: [
        .linkedFramework("AppKit"),
        .linkedFramework("UniformTypeIdentifiers"),
        .unsafeFlags(["-Xlinker", "-e", "-Xlinker", "_NSExtensionMain", "-Xlinker", "-application_extension"]),
      ]
    ),
  ]
)
