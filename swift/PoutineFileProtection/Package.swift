// swift-tools-version: 6.3

import PackageDescription

// The one owner of file protection and POSIX permissions (N6, concern `file-protection`).
// Dependency-free, so every Swift package that writes files can use it: the sync and git cores,
// the iOS, Watch, Speech and Listening packages and the Mac helpers.
let package = Package(
  name: "PoutineFileProtection",
  platforms: [
    .iOS("26.5"),
    .macOS(.v15),
    .watchOS("26.0"),
  ],
  products: [
    .library(name: "PoutineFileProtection", targets: ["PoutineFileProtection"]),
  ],
  targets: [
    .target(name: "PoutineFileProtection"),
    .testTarget(name: "PoutineFileProtectionTests", dependencies: ["PoutineFileProtection"]),
  ]
)
