// swift-tools-version: 6.3

import PackageDescription

// The one Swift owner of kind facts, generated from kinds/*.kind.toml. No dependencies, so the
// sync core and the capture code can share it.
let package = Package(
  name: "PoutineRegistry",
  platforms: [
    .iOS("26.5"),
    .macOS(.v15),
    .watchOS("26.0"),
  ],
  products: [
    .library(name: "PoutineRegistry", targets: ["PoutineRegistry"]),
  ],
  targets: [
    .target(name: "PoutineRegistry"),
    .testTarget(name: "PoutineRegistryTests", dependencies: ["PoutineRegistry"]),
  ]
)
