// swift-tools-version: 6.2

import PackageDescription

// Sandboxed-agent launcher (docs/sandboxed-agents-design.md D2). The helper
// runs agent Python under a deny-by-default Seatbelt profile with resource
// limits; it has no dependencies so it builds in seconds for tests.
let package = Package(
  name: "PoutineSandboxHelper",
  platforms: [
    .macOS(.v26),
  ],
  products: [
    .executable(name: "PoutineSandboxHelper", targets: ["PoutineSandboxHelper"]),
    .library(name: "PoutineSandboxHelperCore", targets: ["PoutineSandboxHelperCore"]),
  ],
  targets: [
    .target(name: "PoutineSandboxHelperCore"),
    .executableTarget(
      name: "PoutineSandboxHelper",
      dependencies: ["PoutineSandboxHelperCore"]
    ),
    .testTarget(
      name: "PoutineSandboxHelperTests",
      dependencies: ["PoutineSandboxHelperCore"]
    ),
  ]
)
