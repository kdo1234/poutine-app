import CryptoKit
import Foundation
import UniformTypeIdentifiers

/// Whether a shared file is a source, by the same rules as `captureSource`
/// (`src/domain/captureSource.ts`: `sniffMediaType`, then `sourceMediaTypeOf`
/// for purpose `source`). MIME comes from the system type for that extension
/// (`mediaTypes.ts`); `.msg` is the one extension that type does not name.
/// The phone stores the source. It does not extract text.
enum SourceFileCapture {
  static let sniffLength = 512

  enum Decision: Equatable {
    case keep(mediaType: String, mimeType: String)
    case refuse(String)
  }

  enum CaptureError: Error, Equatable, LocalizedError {
    case unreadable(String)

    var errorDescription: String? {
      switch self {
      case .unreadable(let name): "\(quoted(name)) couldn't be read."
      }
    }
  }

  /// `source_file_` and the first 12 hex digits of the SHA-256. `captureSource` uses this when it has the bytes.
  static func sourceId(contentHash: String) -> String {
    "source_file_\(contentHash.prefix(12))"
  }

  static func contentHash(of data: Data) -> String {
    hex(SHA256.hash(data: data))
  }

  static func contentHash(of url: URL, name: String) throws -> String {
    do {
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() } // best-effort: closing a finished handle never fails the caller
      var hasher = SHA256()
      while let chunk = try handle.read(upToCount: 64 * 1024), !chunk.isEmpty {
        hasher.update(data: chunk)
      }
      return hex(hasher.finalize())
    } catch let error as CaptureError {
      throw error
    } catch {
      throw CaptureError.unreadable(name)
    }
  }

  static func byteSize(of url: URL, name: String) throws -> Int {
    do {
      let values = try FileManager.default.attributesOfItem(atPath: url.path)
      guard let number = values[.size] as? NSNumber else { throw CaptureError.unreadable(name) }
      let size = number.intValue
      guard size >= 0 else { throw CaptureError.unreadable(name) }
      return size
    } catch let error as CaptureError {
      throw error
    } catch {
      throw CaptureError.unreadable(name)
    }
  }

  /// The leading bytes `sniffMediaType` reads. Nothing past `sniffLength` is read.
  static func head(of url: URL, name: String) throws -> Data {
    do {
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() } // best-effort: closing a finished handle never fails the caller
      return try handle.read(upToCount: sniffLength) ?? Data()
    } catch let error as CaptureError {
      throw error
    } catch {
      throw CaptureError.unreadable(name)
    }
  }

  static func refusal(name: String, head: Data) -> String? {
    if case .refuse(let message) = decision(name: name, head: head) { return message }
    return nil
  }

  /// Why a kept file has no text, by `captureSource`'s `mediaWithoutText`. Nil when a Mac can extract it.
  static func noTextReason(mediaType: String) -> String? {
    switch mediaType {
    case "image": "No text is extracted from images."
    case "other": "No text is extracted from this kind of file."
    default: nil
    }
  }

  static func decision(name: String, head: Data) -> Decision {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let ext = fileExtension(of: trimmed)
    if let replacement = oldOffice[ext] {
      return .refuse("\(quoted(trimmed)) is an old Office format. Save it as .\(replacement) and add it again.")
    }
    return kept(media: sniffed(ext: ext, head: head))
  }

  /// The same order as `sourceMediaTypeOf`.
  private static func kept(media: Media) -> Decision {
    if media.ext == "pdf" { return .keep(mediaType: "pdf", mimeType: media.mime) }
    if media.ext == "eml" || media.ext == "msg" { return .keep(mediaType: "email", mimeType: media.mime) }
    if media.kind == .image { return .keep(mediaType: "image", mimeType: media.mime) }
    if media.ext == "docx" || media.ext == "xlsx" || media.ext == "pptx" || media.ext == "csv" {
      return .keep(mediaType: "office", mimeType: media.mime)
    }
    if media.kind == .text, media.ext != "json" { return .keep(mediaType: "text", mimeType: media.mime) }
    return .keep(mediaType: "other", mimeType: media.mime)
  }

  /// Image and PDF bytes win over the name. A ZIP names a docx, xlsx, pptx, or zip.
  /// A mismatch keeps the name, which is what intake does for a source.
  private static func sniffed(ext: String, head: Data) -> Media {
    let bytes = [UInt8](head)
    if let image = imageExtension(bytes) { return named(image) }
    if isPdf(bytes) { return named("pdf") }
    if isZip(bytes) {
      if zipContainers.contains(ext) { return named(ext) }
      return named(ext.isEmpty ? "zip" : ext)
    }
    if confirmedByName.contains(ext) || (ext != "svg" && named(ext).kind == .image) { return named(ext) }
    if looksLikeText(bytes) {
      if textExtensions.contains(ext) || ext == "svg" || knownExtensions.contains(ext) { return named(ext) }
      return Media(ext: ext, mime: plainTextMime, kind: .text)
    }
    return named(ext)
  }

  private static func named(_ ext: String) -> Media {
    let mime = mime(for: ext)
    return Media(ext: ext, mime: mime, kind: kind(of: mime))
  }

  /// `.msg` has no system MIME. Every other extension uses the system type, matching `mimeTypeForFileName`.
  private static func mime(for ext: String) -> String {
    if ext == "msg" { return "application/vnd.ms-outlook" }
    return UTType(filenameExtension: ext)?.preferredMIMEType ?? ""
  }

  private static func kind(of mime: String) -> Kind {
    if mime.hasPrefix("image/") { return .image }
    if mime.hasPrefix("text/") || mime == UTType.json.preferredMIMEType { return .text }
    return .document
  }

  private static func fileExtension(of name: String) -> String {
    guard let match = name.range(of: #"\.([A-Za-z0-9]+)$"#, options: .regularExpression) else { return "" }
    return String(name[match].dropFirst()).lowercased()
  }

  private static func quoted(_ name: String) -> String {
    let shown = name.trimmingCharacters(in: .whitespacesAndNewlines)
    return "“\(shown.isEmpty ? "The file" : shown)”"
  }

  private static func hex(_ digest: SHA256.Digest) -> String {
    digest.map { String(format: "%02x", $0) }.joined()
  }

  /// The extension `imageFormatFromBytes` would name. Its MIME comes from `mime(for:)`.
  private static func imageExtension(_ bytes: [UInt8]) -> String? {
    if hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) { return "png" }
    if hasPrefix(bytes, [0xff, 0xd8, 0xff]) { return "jpg" }
    if ascii(bytes, 0, 6) == "GIF87a" || ascii(bytes, 0, 6) == "GIF89a" { return "gif" }
    if ascii(bytes, 0, 4) == "RIFF", ascii(bytes, 8, 12) == "WEBP" { return "webp" }
    if hasPrefix(bytes, [0x49, 0x49, 0x2a, 0x00]) || hasPrefix(bytes, [0x4d, 0x4d, 0x00, 0x2a]) { return "tiff" }
    if ascii(bytes, 4, 8) == "ftyp" {
      let brand = ascii(bytes, 8, 12)
      if heicBrands.contains(brand) { return "heic" }
      if avifBrands.contains(brand) { return "avif" }
    }
    return nil
  }

  private static func isPdf(_ bytes: [UInt8]) -> Bool {
    ascii(bytes, 0, 5) == "%PDF-"
  }

  private static func isZip(_ bytes: [UInt8]) -> Bool {
    bytes.count >= 4 && bytes[0] == 0x50 && bytes[1] == 0x4b && (bytes[2] == 0x03 || bytes[2] == 0x05) && (bytes[3] == 0x04 || bytes[3] == 0x06)
  }

  /// UTF-8 with no NUL. One character cut off at the sniff boundary still counts, as `TextDecoder` stream mode does.
  private static func looksLikeText(_ bytes: [UInt8]) -> Bool {
    if bytes.contains(0) { return false }
    if decodes(bytes) { return true }
    for extra in 1...3 where bytes.count > extra && incompleteTail(Array(bytes.suffix(extra))) && decodes(bytes.dropLast(extra)) {
      return true
    }
    return false
  }

  private static func decodes(_ bytes: some Sequence<UInt8>) -> Bool {
    String(bytes: Array(bytes), encoding: .utf8) != nil
  }

  private static func incompleteTail(_ bytes: [UInt8]) -> Bool {
    guard let lead = bytes.first else { return false }
    let expected: Int
    if lead & 0b1110_0000 == 0b1100_0000 { expected = 2 }
    else if lead & 0b1111_0000 == 0b1110_0000 { expected = 3 }
    else if lead & 0b1111_1000 == 0b1111_0000 { expected = 4 }
    else { return false }
    guard bytes.count < expected else { return false }
    return bytes.dropFirst().allSatisfy { $0 & 0b1100_0000 == 0b1000_0000 }
  }

  private static func hasPrefix(_ bytes: [UInt8], _ signature: [UInt8]) -> Bool {
    guard bytes.count >= signature.count else { return false }
    return zip(bytes, signature).allSatisfy { $0 == $1 }
  }

  private static func ascii(_ bytes: [UInt8], _ start: Int, _ end: Int) -> String {
    guard start >= 0, end >= start, bytes.count >= end else { return "" }
    return String(bytes: bytes[start..<end], encoding: .ascii) ?? ""
  }

  private struct Media: Equatable {
    var ext: String
    var mime: String
    var kind: Kind
  }

  private enum Kind { case image, text, document }

  private static let plainTextMime = UTType.plainText.preferredMIMEType ?? ""
  private static let oldOffice = ["doc": "docx", "xls": "xlsx", "ppt": "pptx"]
  private static let textExtensions: Set<String> = ["txt", "md", "markdown", "csv", "json"]
  private static let zipContainers: Set<String> = ["docx", "xlsx", "pptx", "zip"]
  private static let confirmedByName: Set<String> = ["pdf", "docx", "xlsx", "pptx", "zip", "msg"]
  private static let knownExtensions: Set<String> = [
    "pdf", "txt", "md", "markdown", "csv", "json", "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "avif", "bmp",
    "tiff", "tif", "svg", "mp4", "mov", "mp3", "wav", "zip", "eml", "msg", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  ]
  private static let heicBrands: Set<String> = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]
  private static let avifBrands: Set<String> = ["avif", "avis"]
}
