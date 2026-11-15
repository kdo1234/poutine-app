import Darwin

/// `O_NOFOLLOW` walk for in-place restore. The iOS plugin and the GitCore tests
/// pass `deletionFollowsSymlink` into `RestoreSymlinkWalk`. PoutineGitCore stays
/// free of this import (SYNC-5).
public enum PosixRestoreSymlinkWalk {
  /// True when an intermediate component of `parts` under `root` is a symlink.
  /// The last component may be a link. A root that cannot be opened without
  /// following a link is treated as unsafe.
  public static func deletionFollowsSymlink(root: String, parts: [String]) -> Bool {
    let rootFd = Darwin.open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
    if rootFd < 0 { return true }
    defer { close(rootFd) }
    var directory = rootFd
    var opened: [Int32] = []
    defer {
      for fd in opened { close(fd) }
    }
    for part in parts.dropLast() {
      var info = Darwin.stat()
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
