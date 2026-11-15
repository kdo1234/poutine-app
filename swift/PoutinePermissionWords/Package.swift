// swift-tools-version: 6.3

import PackageDescription

// The one Swift owner of the words for a denied OS permission (Z13), generated from
// shared/permission-words.json (the same file src/domain/permissions.ts reads). Dependency-free,
// so the sync core, the speech core and the capture code share it.
let package = Package(
  name: "PoutinePermissionWords",
  platforms: [
    .iOS("26.5"),
    .macOS(.v15),
    .watchOS("26.0"),
  ],
  products: [
    .library(name: "PoutinePermissionWords", targets: ["PoutinePermissionWords"]),
  ],
  targets: [
    .target(name: "PoutinePermissionWords"),
    .testTarget(name: "PoutinePermissionWordsTests", dependencies: ["PoutinePermissionWords"]),
  ]
)
