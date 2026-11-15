import Foundation
import PoutineSyncCore
import Testing

private func makeDirectory() throws -> URL {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-missing-file-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  return root
}

@Test func vaultMissingFileMatchesTheErrorsOfReadingAMissingFile() throws {
  let root = try makeDirectory()
  defer { try? FileManager.default.removeItem(at: root) }
  let missing = root.appendingPathComponent("settings.yaml")

  do {
    _ = try String(contentsOf: missing, encoding: .utf8)
    Issue.record("reading a missing file should throw")
  } catch {
    #expect(VaultMissingFile.matches(error))
  }
  do {
    _ = try Data(contentsOf: missing)
    Issue.record("reading a missing file should throw")
  } catch {
    #expect(VaultMissingFile.matches(error))
  }
}

@Test func vaultMissingFileMatchesByCodeNotByLocalizedMessage() {
  #expect(VaultMissingFile.matches(CocoaError(.fileReadNoSuchFile)))
  #expect(VaultMissingFile.matches(CocoaError(.fileNoSuchFile)))
  #expect(VaultMissingFile.matches(POSIXError(.ENOENT)))
  #expect(VaultMissingFile.matches(NSError(domain: NSCocoaErrorDomain, code: CocoaError.Code.fileReadUnknown.rawValue, userInfo: [NSUnderlyingErrorKey: POSIXError(.ENOENT)])))
}

@Test func vaultMissingFileIsFalseForAFileThatMayExist() throws {
  let root = try makeDirectory()
  defer { try? FileManager.default.removeItem(at: root) }
  // Reading a directory as a file: it exists, so the answer is unreadable, not absent.
  do {
    _ = try String(contentsOf: root, encoding: .utf8)
    Issue.record("reading a directory as text should throw")
  } catch {
    #expect(!VaultMissingFile.matches(error))
  }
  #expect(!VaultMissingFile.matches(CocoaError(.fileReadNoPermission)))
  #expect(!VaultMissingFile.matches(POSIXError(.EACCES)))
  #expect(!VaultMissingFile.matches(VaultPathContainmentError.unsafePath("../x")))
  #expect(!VaultMissingFile.matches(NSError(domain: "Other", code: 1, userInfo: [NSLocalizedDescriptionKey: "no such file"])))
}
