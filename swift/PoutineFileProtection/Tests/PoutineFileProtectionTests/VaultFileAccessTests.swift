import Foundation
import Testing
@testable import PoutineFileProtection
#if os(Windows)
import WinSDK
#endif

@Suite struct VaultFileAccessTests {
  private func temporaryDirectory() throws -> URL {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-file-access-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }

  @Test func replaceRoundTripsAndANestedCoordinateDoesNotDeadlock() throws {
    let root = try temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let url = root.appendingPathComponent("note.txt")
    try VaultFileAccess.replace(Data("one".utf8), at: url)
    #expect(try Data(contentsOf: url) == Data("one".utf8))
    try VaultFileAccess.coordinateWriting(at: url) { outer in
      try VaultFileAccess.replace("two", at: outer)
    }
    #expect(try String(contentsOf: url, encoding: .utf8) == "two")
  }

  @Test func createFileWritesBytesAndAMissingParentFailsTheReplace() throws {
    let root = try temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let created = root.appendingPathComponent("made.txt")
    #expect(VaultFileAccess.createFile(atPath: created.path, contents: Data("x".utf8)))
    #expect(try Data(contentsOf: created) == Data("x".utf8))
    let missing = root.appendingPathComponent("nope").appendingPathComponent("file.txt")
    #expect(throws: (any Error).self) {
      try VaultFileAccess.replace(Data("z".utf8), at: missing)
    }
  }

  #if os(Windows)
  /// Opens `url` as a scanner or an indexer does, refusing others the right to delete or rename it,
  /// runs `body`, and lets go once Windows has refused it `count` times.
  private func whileHeldOpen(_ url: URL, untilRefusal count: Int, _ body: () throws -> Void) throws {
    let handle = url.path.withCString(encodedAs: UTF16.self) { path in
      CreateFileW(path, DWORD(GENERIC_READ), DWORD(FILE_SHARE_READ), nil, DWORD(OPEN_EXISTING), DWORD(FILE_ATTRIBUTE_NORMAL), nil)
    }
    let held = try #require(handle == INVALID_HANDLE_VALUE ? nil : handle)
    let address = UInt(bitPattern: held)
    try VaultFileAccess.$onInUseRefusal.withValue({ refusals in
      if refusals == count { _ = CloseHandle(HANDLE(bitPattern: address)) }
    }, operation: body)
  }

  @Test func aReplaceAndARemovalWaitOutAnotherProgramHoldingTheFile() throws {
    let root = try temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let url = root.appendingPathComponent("note.txt")
    try VaultFileAccess.replace(Data("one".utf8), at: url)
    // The thirtieth refusal comes after more than four seconds of retrying: a scanner on a busy hard
    // disk holds a new file that long, and longer than a short retry lasts.
    try whileHeldOpen(url, untilRefusal: 30) { try VaultFileAccess.replace(Data("two".utf8), at: url) }
    #expect(try Data(contentsOf: url) == Data("two".utf8))
    try whileHeldOpen(url, untilRefusal: 1) { try VaultFileAccess.remove(url) }
    #expect(!FileManager.default.fileExists(atPath: url.path))
  }
  #endif
}
