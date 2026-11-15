import Foundation
import XCTest

/// The one way a Swift package test is skipped (Y11; the vitest twin is src/test/skipPolicy.ts).
/// The concern-owners check `ci-no-silent-skip` fails on a raw `XCTSkip` anywhere else.
///
/// - A required test whose requirement this machine lacks (a built helper binary) skips
///   visibly locally, and under CI (`CI` set) the skip is a failure.
/// - An opt-in test (a real speech engine) skips unless its env flag is 1, saying how to opt in;
///   it is never part of CI.
public enum TestSkip {
  public static func runningInCI(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> Bool {
    let value = (environment["CI"] ?? "").trimmingCharacters(in: .whitespaces).lowercased()
    return !value.isEmpty && value != "0" && value != "false"
  }

  /// The error to throw for a missing requirement: an `XCTSkip` locally, a failure under CI.
  public static func missing(_ reason: String, environment: [String: String] = ProcessInfo.processInfo.environment) -> Error {
    runningInCI(environment) ? RequiredTestSkippedInCI(reason: reason) : XCTSkip(reason)
  }

  /// Skips unless `flag` is 1 in the environment (an opt-in test).
  public static func requireOptIn(
    _ flag: String,
    toRun what: String,
    environment: [String: String] = ProcessInfo.processInfo.environment
  ) throws {
    guard environment[flag] == "1" else { throw XCTSkip("opt-in: set \(flag)=1 to run \(what)") }
  }
}

public struct RequiredTestSkippedInCI: Error, CustomStringConvertible {
  public let reason: String
  public var description: String {
    "A required test would be skipped under CI: \(reason). CI must provide what it needs (TestSkip.swift)."
  }
}
