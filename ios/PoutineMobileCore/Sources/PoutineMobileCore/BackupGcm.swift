import CommonCrypto
import CryptoKit
import Foundation
import PoutineFileProtection
import PoutineCapture

/// The iOS twin of the Mac's password-protected backups (electron/backupGcm.ts), so either app
/// reads the other's `.tgz.enc`: AES-256-GCM with PBKDF2-SHA256 (600000 iterations) and 64 KiB
/// chunks. The 41-byte header is "POUTGCM1", format 1, KDF 1, the iterations, a 16-byte salt, a
/// 7-byte nonce prefix and the chunk size. Each chunk's 12-byte nonce is that prefix, a 4-byte
/// counter and a final-chunk flag, and every chunk binds the header as additional data. Files
/// stream through one chunk at a time.
enum BackupGcm {
  static let magic = Data("POUTGCM1".utf8)
  static let headerLength = 41
  static let chunkSize = 65_536
  static let iterations: UInt32 = 600_000
  static let tagLength = 16
  private static let formatByte: UInt8 = 1
  private static let kdfByte: UInt8 = 1

  /// Encrypts `plain` into `archive` through `<archive>.partial`, so no half-written archive is left.
  static func encrypt(plain: URL, to archive: URL, password: String) throws {
    let partial = URL(fileURLWithPath: archive.path + ".partial")
    _ = SurfacedMobileFailure.optional("mobile.backup_gcm.remove_item", absentIfMissing: true, { try FileManager.default.removeItem(at: partial) })
    do {
      try writeEncrypted(plain: plain, to: partial, password: password)
      _ = SurfacedMobileFailure.optional("mobile.backup_gcm.remove_item_2", absentIfMissing: true, { try FileManager.default.removeItem(at: archive) })
      try FileManager.default.moveItem(at: partial, to: archive)
    } catch {
      _ = SurfacedMobileFailure.optional("mobile.backup_gcm.remove_item_3", absentIfMissing: true, { try FileManager.default.removeItem(at: partial) })
      throw error
    }
  }

  /// Decrypts `archive` into `plain`. A wrong password, a damaged or truncated file, or a file
  /// of another format throws `GitRepoArchiveStoreError.wrongPassword` and leaves no `plain`.
  static func decrypt(archive: URL, to plain: URL, password: String) throws {
    do {
      try readEncrypted(archive: archive, to: plain, password: password)
    } catch {
      _ = SurfacedMobileFailure.optional("mobile.backup_gcm.remove_item_4", absentIfMissing: true, { try FileManager.default.removeItem(at: plain) })
      throw GitRepoArchiveStoreError.wrongPassword
    }
  }

  private static func writeEncrypted(plain: URL, to destination: URL, password: String) throws {
    let salt = randomBytes(16)
    let noncePrefix = randomBytes(7)
    let header = encodeHeader(salt: salt, noncePrefix: noncePrefix)
    let key = try deriveKey(password: password, salt: salt)
    let input = try FileHandle(forReadingFrom: plain)
    defer { try? input.close() } // best-effort: closing a finished handle never fails the caller
    let output = try newFile(destination)
    defer { try? output.close() } // best-effort: closing a finished handle never fails the caller
    try output.write(contentsOf: header)
    // A chunk is sealed only once the next one has started, so the last (possibly full or
    // empty) chunk carries the final flag, as the Mac writes it.
    var pending = try input.read(upToCount: chunkSize) ?? Data()
    var counter: UInt32 = 0
    while true {
      let next = try input.read(upToCount: chunkSize) ?? Data()
      if next.isEmpty {
        try output.write(contentsOf: seal(pending, key: key, header: header, noncePrefix: noncePrefix, counter: counter, final: true))
        break
      }
      try output.write(contentsOf: seal(pending, key: key, header: header, noncePrefix: noncePrefix, counter: counter, final: false))
      counter += 1
      pending = next
    }
    try output.synchronize()
  }

  private static func readEncrypted(archive: URL, to destination: URL, password: String) throws {
    let size = (try FileManager.default.attributesOfItem(atPath: archive.path)[.size] as? NSNumber)?.intValue ?? 0
    guard size >= headerLength + tagLength else { throw GitRepoArchiveStoreError.wrongPassword }
    let input = try FileHandle(forReadingFrom: archive)
    defer { try? input.close() } // best-effort: closing a finished handle never fails the caller
    let header = try input.read(upToCount: headerLength) ?? Data()
    let (salt, noncePrefix) = try parseHeader(header)
    let key = try deriveKey(password: password, salt: salt)
    let output = try newFile(destination)
    defer { try? output.close() } // best-effort: closing a finished handle never fails the caller
    var offset = headerLength
    var counter: UInt32 = 0
    while offset < size {
      let remaining = size - offset
      let final = remaining <= chunkSize + tagLength
      let cipherLength = final ? remaining - tagLength : chunkSize
      guard cipherLength >= 0, let sealed = try input.read(upToCount: cipherLength + tagLength),
            sealed.count == cipherLength + tagLength else { throw GitRepoArchiveStoreError.wrongPassword }
      let box = try AES.GCM.SealedBox(
        nonce: nonce(noncePrefix, counter: counter, final: final),
        ciphertext: sealed.prefix(cipherLength),
        tag: sealed.suffix(tagLength)
      )
      try output.write(contentsOf: AES.GCM.open(box, using: key, authenticating: header))
      offset += cipherLength + tagLength
      guard counter < UInt32.max else { throw GitRepoArchiveStoreError.wrongPassword }
      counter += 1
    }
    try output.synchronize()
  }

  private static func newFile(_ url: URL) throws -> FileHandle {
    guard VaultFileAccess.createFile(atPath: url.path, contents: nil) else {
      throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: url.path])
    }
    return try FileHandle(forWritingTo: url)
  }

  private static func seal(_ plain: Data, key: SymmetricKey, header: Data, noncePrefix: Data, counter: UInt32, final: Bool) throws -> Data {
    let box = try AES.GCM.seal(plain, using: key, nonce: nonce(noncePrefix, counter: counter, final: final), authenticating: header)
    return box.ciphertext + box.tag
  }

  private static func nonce(_ prefix: Data, counter: UInt32, final: Bool) throws -> AES.GCM.Nonce {
    var bytes = prefix
    bytes.append(contentsOf: bigEndian(counter))
    bytes.append(final ? 1 : 0)
    return try AES.GCM.Nonce(data: bytes)
  }

  private static func encodeHeader(salt: Data, noncePrefix: Data) -> Data {
    var header = magic
    header.append(formatByte)
    header.append(kdfByte)
    header.append(contentsOf: bigEndian(iterations))
    header.append(salt)
    header.append(noncePrefix)
    header.append(contentsOf: bigEndian(UInt32(chunkSize)))
    return header
  }

  private static func parseHeader(_ header: Data) throws -> (salt: Data, noncePrefix: Data) {
    let bytes = [UInt8](header)
    guard bytes.count == headerLength, Data(bytes[0..<8]) == magic,
          bytes[8] == formatByte, bytes[9] == kdfByte,
          readBigEndian(bytes, at: 10) == iterations, readBigEndian(bytes, at: 37) == UInt32(chunkSize) else {
      throw GitRepoArchiveStoreError.wrongPassword
    }
    return (Data(bytes[14..<30]), Data(bytes[30..<37]))
  }

  private static func deriveKey(password: String, salt: Data) throws -> SymmetricKey {
    let passwordBytes = Array(password.utf8)
    var derived = [UInt8](repeating: 0, count: 32)
    let status = salt.withUnsafeBytes { saltBytes in
      passwordBytes.withUnsafeBufferPointer { passwordBuffer in
        passwordBuffer.withMemoryRebound(to: Int8.self) { passwordChars in
          CCKeyDerivationPBKDF(
            CCPBKDFAlgorithm(kCCPBKDF2),
            passwordChars.baseAddress, passwordChars.count,
            saltBytes.bindMemory(to: UInt8.self).baseAddress, salt.count,
            CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), iterations,
            &derived, derived.count
          )
        }
      }
    }
    guard status == kCCSuccess else { throw GitRepoArchiveStoreError.wrongPassword }
    return SymmetricKey(data: derived)
  }

  private static func randomBytes(_ count: Int) -> Data {
    SymmetricKey(size: SymmetricKeySize(bitCount: count * 8)).withUnsafeBytes { Data($0) }
  }

  private static func bigEndian(_ value: UInt32) -> [UInt8] {
    [UInt8(value >> 24 & 0xFF), UInt8(value >> 16 & 0xFF), UInt8(value >> 8 & 0xFF), UInt8(value & 0xFF)]
  }

  private static func readBigEndian(_ bytes: [UInt8], at offset: Int) -> UInt32 {
    bytes[offset..<offset + 4].reduce(0) { $0 << 8 | UInt32($1) }
  }
}
