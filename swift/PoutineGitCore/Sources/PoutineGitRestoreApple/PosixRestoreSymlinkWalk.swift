#if canImport(Darwin)
import Darwin
#elseif os(Linux)
import Glibc
#endif

#if os(Windows)
import Foundation
import WinSDK

/// The in-place restore's link walk on Windows, with the POSIX walk's answers: Windows has no
/// `openat`, so each folder's attributes are read without following it. A junction counts as a link.
public enum PosixRestoreSymlinkWalk {
  /// True when an intermediate component of `parts` under `root` is a symlink or a junction.
  /// The last component may be a link. A root that is itself a link, or is no folder, is unsafe.
  public static func deletionFollowsSymlink(root: String, parts: [String]) -> Bool {
    guard let rootAttributes = attributes(root), isFolder(rootAttributes), !isLink(rootAttributes) else { return true }
    var directory = root
    for part in parts.dropLast() {
      directory += "/" + part
      guard let found = attributes(directory) else { return false }
      if isLink(found) { return true }
      if !isFolder(found) { return false }
    }
    return false
  }

  private static func attributes(_ path: String) -> DWORD? {
    let native = path.replacingOccurrences(of: "/", with: "\\")
    let value = native.withCString(encodedAs: UTF16.self) { GetFileAttributesW($0) }
    return value == INVALID_FILE_ATTRIBUTES ? nil : value
  }

  private static func isFolder(_ value: DWORD) -> Bool { value & DWORD(FILE_ATTRIBUTE_DIRECTORY) != 0 }

  private static func isLink(_ value: DWORD) -> Bool { value & DWORD(FILE_ATTRIBUTE_REPARSE_POINT) != 0 }
}
#else
/// `O_NOFOLLOW` walk for in-place restore. The iOS plugin and the GitCore tests
/// pass `deletionFollowsSymlink` into `RestoreSymlinkWalk`. PoutineGitCore stays
/// free of this import (SYNC-5).
public enum PosixRestoreSymlinkWalk {
  /// True when an intermediate component of `parts` under `root` is a symlink.
  /// The last component may be a link. A root that cannot be opened without
  /// following a link is treated as unsafe.
  public static func deletionFollowsSymlink(root: String, parts: [String]) -> Bool {
    let rootFd = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
    if rootFd < 0 { return true }
    defer { close(rootFd) }
    var directory = rootFd
    var opened: [Int32] = []
    defer {
      for fd in opened { close(fd) }
    }
    for part in parts.dropLast() {
      var info = stat()
      let listed = part.withCString { name in
        fstatat(directory, name, &info, AT_SYMLINK_NOFOLLOW)
      }
      if listed != 0 { return false }
      if (info.st_mode & S_IFMT) == S_IFLNK { return true }
      let next = part.withCString { name in
        openat(directory, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
      }
      if next < 0 { return errno == ELOOP }
      opened.append(next)
      directory = next
    }
    return false
  }
}
#endif
