import Clibgit2
import Testing
@testable import PoutineGitCore

@Suite struct LibGit2CallSuite {
  private let hex = "0123456789abcdef0123456789abcdef01234567"

  @Test func parseAndHexRoundTripAnObjectId() throws {
    let oid = try LibGit2Call.parseOid(hex)
    #expect(LibGit2Call.oidHex(oid) == hex)
  }

  @Test func oidEqualsComparesIds() throws {
    let a = try LibGit2Call.parseOid(hex)
    let b = try LibGit2Call.parseOid(hex)
    let c = try LibGit2Call.parseOid("fedcba9876543210fedcba9876543210fedcba98")
    #expect(LibGit2Call.oidEquals(a, b))
    #expect(!LibGit2Call.oidEquals(a, c))
  }

  @Test func checkPassesNonNegativeAndThrowsTheMessageOnNegative() {
    LibGit2Runtime.initialize()
    #expect(throws: Never.self) { try LibGit2Call.check(0, "ok") }
    do {
      try LibGit2Call.check(-1, "Unable to do it.")
      Issue.record("check(-1) did not throw")
    } catch LibGit2RepositoryError.operationFailed(let text) {
      #expect(text.hasPrefix("Unable to do it."))
    } catch {
      Issue.record("unexpected error \(error)")
    }
  }

  @Test func parseRejectsATextThatIsNotAnObjectId() {
    LibGit2Runtime.initialize()
    do {
      _ = try LibGit2Call.parseOid("not-an-oid")
      Issue.record("parseOid did not throw")
    } catch LibGit2RepositoryError.operationFailed(let text) {
      #expect(text.hasPrefix("Unable to parse git object id."))
    } catch {
      Issue.record("unexpected error \(error)")
    }
  }
}
