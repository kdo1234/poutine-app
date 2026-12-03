#if canImport(Glibc)
import Glibc
#else
import Darwin
#endif
import PoutineSyncCore

/// Apple and Linux POSIX calls for `VaultPathContainment`. The platform edge calls
/// `install()`, and the first containment call does the same when this
/// adapter is linked.
public enum VaultPathPosix {
  public static func install() {
    VaultPathFilesInstall.shared.install(PosixVaultPathFiles())
  }
}

private struct PosixVaultPathFiles: VaultPathFiles {
  func resolvedExistingPath(_ path: String) -> String? {
    path.withCString { pointer in
      guard let real = realpath(pointer, nil) else { return nil }
      defer { free(real) }
      return String(cString: real)
    }
  }

  func status(_ path: String) -> VaultPathStatus {
    path.withCString { pointer in
      var info = stat()
      let rc = lstat(pointer, &info)
      let err = errno
      if rc != 0 {
        return VaultPathStatus(found: false, errno: err, isSymlink: false)
      }
      let symlink = (info.st_mode & S_IFMT) == S_IFLNK
      return VaultPathStatus(found: true, errno: 0, isSymlink: symlink)
    }
  }

  func linkText(_ path: String) -> String? {
    path.withCString { pointer in
      let capacity = Int(PATH_MAX)
      let buffer = UnsafeMutablePointer<CChar>.allocate(capacity: capacity)
      defer { buffer.deallocate() }
      let length = readlink(pointer, buffer, capacity - 1)
      guard length > 0 else { return nil }
      buffer[length] = 0
      return String(cString: buffer)
    }
  }

  func exclusiveOpen(_ path: String, mode: UInt16 = 0o600) -> VaultPathCall {
    path.withCString { pointer in
      let fd = open(pointer, O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY, mode_t(mode))
      return VaultPathCall(value: Int(fd), errno: errno)
    }
  }

  func readOnlyOpen(_ path: String) -> VaultPathCall {
    path.withCString { pointer in
      let fd = open(pointer, O_RDONLY)
      return VaultPathCall(value: Int(fd), errno: errno)
    }
  }

  func writeBytes(fd: Int32, base: UnsafeRawPointer, count: Int) -> VaultPathCall {
    let wrote = write(fd, base, count)
    return VaultPathCall(value: Int(wrote), errno: errno)
  }

  func syncFile(_ fd: Int32) -> VaultPathCall {
    let rc = fsync(fd)
    return VaultPathCall(value: Int(rc), errno: errno)
  }

  func closeFile(_ fd: Int32) -> VaultPathCall {
    let rc = close(fd)
    return VaultPathCall(value: Int(rc), errno: errno)
  }

  func hardLink(_ source: String, _ destination: String) -> VaultPathCall {
    source.withCString { from in
      destination.withCString { to in
        let rc = link(from, to)
        return VaultPathCall(value: Int(rc), errno: errno)
      }
    }
  }

  func removeItem(_ path: String) -> VaultPathCall {
    path.withCString { pointer in
      let rc = unlink(pointer)
      return VaultPathCall(value: Int(rc), errno: errno)
    }
  }

  func replaceItem(_ source: String, _ destination: String) -> VaultPathCall {
    source.withCString { from in
      destination.withCString { to in
        let rc = rename(from, to)
        return VaultPathCall(value: Int(rc), errno: errno)
      }
    }
  }

  func processId() -> Int32 {
    getpid()
  }
}

@_cdecl("poutine_install_vault_path_files")
public func poutine_install_vault_path_files() {
  VaultPathPosix.install()
}
