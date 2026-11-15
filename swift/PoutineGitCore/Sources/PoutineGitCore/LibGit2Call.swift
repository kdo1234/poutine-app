import Clibgit2
import Foundation

/// The libgit2 call helpers the bundled driver and the history rewrite share: turn a negative
/// return code into the last libgit2 error, and convert object ids to and from text.
enum LibGit2Call {
  static func check(_ code: Int32, _ message: String) throws {
    guard code < 0 else { return }
    let detail = git_error_last().flatMap { error -> String? in
      guard let text = error.pointee.message else { return nil }
      return String(cString: text)
    }
    throw LibGit2RepositoryError.operationFailed(detail.map { "\(message) \($0)" } ?? message)
  }

  static func parseOid(_ value: String) throws -> git_oid {
    var oid = git_oid()
    try check(git_oid_fromstr(&oid, value), "Unable to parse git object id.")
    return oid
  }

  static func oidHex(_ oid: git_oid) -> String {
    var copy = oid
    let size = Int(GIT_OID_SHA1_HEXSIZE) + 1
    let buffer = UnsafeMutablePointer<CChar>.allocate(capacity: size)
    defer { buffer.deallocate() }
    git_oid_tostr(buffer, size, &copy)
    return String(cString: buffer)
  }

  static func oidEquals(_ lhs: git_oid, _ rhs: git_oid) -> Bool {
    var lhs = lhs
    var rhs = rhs
    return git_oid_equal(&lhs, &rhs) == 1
  }
}
