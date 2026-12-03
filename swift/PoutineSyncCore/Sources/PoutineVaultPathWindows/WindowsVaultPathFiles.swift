import Foundation
import WinSDK
import ucrt
import PoutineSyncCore

/// Win32 calls for `VaultPathContainment`. The platform edge links this library,
/// and the first containment call installs it.
public enum WindowsVaultPathFiles {
  public static func install() {
    VaultPathFilesInstall.shared.install(Win32VaultPathFiles())
  }
}

private struct Win32VaultPathFiles: VaultPathFiles {
  func resolvedExistingPath(_ path: String) -> String? {
    let native = nativePath(path)
    guard !native.isEmpty else { return nil }
    let handle = openHandle(native, access: DWORD(FILE_READ_ATTRIBUTES), disposition: DWORD(OPEN_EXISTING), flags: DWORD(FILE_FLAG_BACKUP_SEMANTICS))
    guard let handle else { return nil }
    defer { _ = CloseHandle(handle) }
    let capacity = 32_768
    let buffer = UnsafeMutablePointer<WCHAR>.allocate(capacity: capacity)
    defer { buffer.deallocate() }
    let length = GetFinalPathNameByHandleW(handle, buffer, DWORD(capacity), DWORD(VOLUME_NAME_DOS))
    guard length > 0, length < DWORD(capacity) else { return nil }
    var text = String(decoding: UnsafeBufferPointer(start: buffer, count: Int(length)), as: UTF16.self)
    if text.hasPrefix("\\\\?\\UNC\\") {
      text = "\\\\" + text.dropFirst(8)
    } else if text.hasPrefix("\\\\?\\") {
      text = String(text.dropFirst(4))
    }
    return text
  }

  func status(_ path: String) -> VaultPathStatus {
    let native = nativePath(path)
    let attributes = native.withCString(encodedAs: UTF16.self) { GetFileAttributesW($0) }
    if attributes == INVALID_FILE_ATTRIBUTES {
      return VaultPathStatus(found: false, errno: errnoCode(GetLastError()), isSymlink: false)
    }
    let reparse = (attributes & DWORD(FILE_ATTRIBUTE_REPARSE_POINT)) != 0
    return VaultPathStatus(found: true, errno: 0, isSymlink: reparse && isLink(native))
  }

  func linkText(_ path: String) -> String? {
    // The walk refuses a reparse point. It does not follow the target.
    _ = path
    return nil
  }

  func exclusiveOpen(_ path: String, mode: UInt16) -> VaultPathCall {
    _ = mode
    guard let handle = openHandle(
      nativePath(path),
      access: DWORD(GENERIC_WRITE),
      disposition: DWORD(CREATE_NEW),
      flags: DWORD(FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT)
    ) else { return VaultPathCall(value: -1, errno: errnoCode(GetLastError())) }
    return adopt(handle, flags: _O_WRONLY | _O_BINARY)
  }

  func readOnlyOpen(_ path: String) -> VaultPathCall {
    guard let handle = openHandle(
      nativePath(path),
      access: DWORD(FILE_READ_ATTRIBUTES),
      disposition: DWORD(OPEN_EXISTING),
      flags: DWORD(FILE_FLAG_BACKUP_SEMANTICS)
    ) else { return VaultPathCall(value: -1, errno: errnoCode(GetLastError())) }
    return adopt(handle, flags: _O_RDONLY | _O_BINARY)
  }

  func writeBytes(fd: Int32, base: UnsafeRawPointer, count: Int) -> VaultPathCall {
    guard count > 0 else { return VaultPathCall(value: 0, errno: 0) }
    let wrote = _write(fd, base, UInt32(count))
    if wrote < 0 { return VaultPathCall(value: -1, errno: crtErrno()) }
    return VaultPathCall(value: Int(wrote), errno: 0)
  }

  func syncFile(_ fd: Int32) -> VaultPathCall {
    let rc = _commit(fd)
    return VaultPathCall(value: Int(rc), errno: rc == 0 ? 0 : crtErrno())
  }

  func closeFile(_ fd: Int32) -> VaultPathCall {
    let rc = _close(fd)
    return VaultPathCall(value: Int(rc), errno: rc == 0 ? 0 : crtErrno())
  }

  func hardLink(_ source: String, _ destination: String) -> VaultPathCall {
    let created = nativePath(source).withCString(encodedAs: UTF16.self) { existing in
      nativePath(destination).withCString(encodedAs: UTF16.self) { link in
        CreateHardLinkW(link, existing, nil)
      }
    }
    if created { return VaultPathCall(value: 0, errno: 0) }
    return VaultPathCall(value: -1, errno: errnoCode(GetLastError()))
  }

  func removeItem(_ path: String) -> VaultPathCall {
    let removed = nativePath(path).withCString(encodedAs: UTF16.self) { DeleteFileW($0) }
    if removed { return VaultPathCall(value: 0, errno: 0) }
    return VaultPathCall(value: -1, errno: errnoCode(GetLastError()))
  }

  func replaceItem(_ source: String, _ destination: String) -> VaultPathCall {
    // Windows refuses while another program (a reader, a virus scanner) has the destination open
    // without sharing deletion. Readers let go quickly, so it is tried again for about a second.
    var failure: DWORD = 0
    for attempt in 1...20 {
      let moved = nativePath(source).withCString(encodedAs: UTF16.self) { from in
        nativePath(destination).withCString(encodedAs: UTF16.self) { to in
          MoveFileExW(from, to, DWORD(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
        }
      }
      if moved { return VaultPathCall(value: 0, errno: 0) }
      failure = GetLastError()
      guard Int32(failure) == ERROR_ACCESS_DENIED || Int32(failure) == ERROR_SHARING_VIOLATION else { break }
      Sleep(DWORD(attempt * 5))
    }
    return VaultPathCall(value: -1, errno: errnoCode(failure))
  }

  func processId() -> Int32 {
    ProcessInfo.processInfo.processIdentifier
  }

  private func isLink(_ path: String) -> Bool {
    var data = WIN32_FIND_DATAW()
    let found = path.withCString(encodedAs: UTF16.self) { FindFirstFileW($0, &data) }
    guard let found, found != INVALID_HANDLE_VALUE else { return true }
    defer { _ = FindClose(found) }
    let tag = data.dwReserved0
    return tag == IO_REPARSE_TAG_SYMLINK || tag == IO_REPARSE_TAG_MOUNT_POINT
  }
}

@_cdecl("poutine_install_vault_path_files")
public func poutine_install_vault_path_files() {
  WindowsVaultPathFiles.install()
}

/// `/D:/vault/note` and `D:\vault\note` both become a Win32 path.
private func nativePath(_ path: String) -> String {
  var text = path.replacingOccurrences(of: "/", with: "\\")
  if text.count >= 4, text.hasPrefix("\\"), text.dropFirst(2).first == ":" {
    text.removeFirst()
  }
  // The Win32 calls stop at 260 characters unless a drive path carries the extended-length prefix.
  if text.utf16.count >= 248, text.dropFirst().hasPrefix(":\\") {
    text = "\\\\?\\" + text
  }
  return text
}

private func openHandle(_ path: String, access: DWORD, disposition: DWORD, flags: DWORD) -> HANDLE? {
  let handle = path.withCString(encodedAs: UTF16.self) { pointer in
    CreateFileW(pointer, access, DWORD(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE), nil, disposition, flags, nil)
  }
  guard let handle, handle != INVALID_HANDLE_VALUE else { return nil }
  return handle
}

/// `_open_osfhandle` owns `handle` when it succeeds.
private func adopt(_ handle: HANDLE, flags: Int32) -> VaultPathCall {
  let fd = _open_osfhandle(intptr_t(Int(bitPattern: handle)), flags)
  if fd < 0 {
    _ = CloseHandle(handle)
    return VaultPathCall(value: -1, errno: crtErrno())
  }
  return VaultPathCall(value: Int(fd), errno: 0)
}

private func crtErrno() -> Int32 {
  var value: Int32 = 0
  _ = _get_errno(&value)
  return value == 0 ? POSIXErrorCode.EIO.rawValue : value
}

private func errnoCode(_ win32: DWORD) -> Int32 {
  switch Int32(win32) {
  case ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND:
    POSIXErrorCode.ENOENT.rawValue
  case ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS:
    POSIXErrorCode.EEXIST.rawValue
  case ERROR_ACCESS_DENIED:
    POSIXErrorCode.EPERM.rawValue
  case ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL:
    POSIXErrorCode.ENOSPC.rawValue
  case ERROR_NOT_SUPPORTED, ERROR_INVALID_FUNCTION, ERROR_CALL_NOT_IMPLEMENTED:
    ENOTSUP
  default:
    POSIXErrorCode.EIO.rawValue
  }
}
