// swift-tools-version:5.9
// Fixture for scripts/mutation-check-swift.test.mjs: a tiny package whose tests guard Limit.swift. Not part of the product.
import PackageDescription

let package = Package(
    name: "MutationFixture",
    targets: [
        .target(name: "MutationFixture"),
        .testTarget(name: "MutationFixtureTests", dependencies: ["MutationFixture"]),
    ]
)
