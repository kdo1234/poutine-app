import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// A note's remote image is downloaded once, when it is inserted (SEC-2), by
// native code outside the web view; the web view re-encodes the bytes and
// caches them in the vault. The iOS PoutineImage plugin's `fetchRemote` runs
// this; Electron main runs the same rules (electron/remoteImageIpc.ts, from
// src/domain/remoteImageFetch.ts). The URL cases are shared in
// shared/contracts/remote-image/url-policy.json:
// - https only, no user info, never a host in the generated host block
//   (`RemoteImageHostCheck`), checked again on every redirect hop (the session
//   never follows one itself). The check does not resolve DNS;
// - at most `maxRedirects` redirects, one timeout for the whole exchange, the
//   body capped at `maxBytes`, no cookies or cache;
// - the body must be a raster image by its own bytes, never SVG or HTML.
// Unlike the Mac, iOS cannot check the address a name resolves to: URLSession
// does not expose it before connecting.

public enum RemoteImageURLPolicy {
  public enum Rejection: String, Error, Sendable {
    case invalidURL = "invalid-url"
    case notHTTPS = "not-https"
    case credentials
    case privateHost = "private-host"
  }

  public static func rejection(_ raw: String) -> Rejection? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let components = URLComponents(string: trimmed), let scheme = components.scheme?.lowercased() else { return .invalidURL }
    guard scheme == "https" else { return scheme == "http" ? .notHTTPS : .invalidURL }
    if components.user != nil || components.password != nil { return .credentials }
    guard let host = components.host, !host.isEmpty else { return .invalidURL }
    return isBlockedHost(host) ? .privateHost : nil
  }

  /// The generated host block. It does not resolve DNS.
  public static func isBlockedHost(_ rawHost: String) -> Bool {
    RemoteImageHostCheck.isBlocked(rawHost)
  }
}

public enum RemoteImageBytes {
  /// The raster image type `data` is by its own signature; nil for anything else.
  public static func sniffMime(_ data: Data) -> String? {
    let bytes = [UInt8](data.prefix(16))
    func starts(_ prefix: [UInt8], at offset: Int = 0) -> Bool {
      bytes.count >= offset + prefix.count && Array(bytes[offset ..< offset + prefix.count]) == prefix
    }
    if starts([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return "image/png" }
    if starts([0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
    if starts(Array("GIF87a".utf8)) || starts(Array("GIF89a".utf8)) { return "image/gif" }
    if starts(Array("RIFF".utf8)), starts(Array("WEBP".utf8), at: 8) { return "image/webp" }
    if starts(Array("ftyp".utf8), at: 4), bytes.count >= 12 {
      let brand = String(decoding: bytes[8 ..< 12], as: UTF8.self)
      if brand == "avif" || brand == "avis" { return "image/avif" }
      if ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].contains(brand) { return "image/heic" }
    }
    return nil
  }
}

/// Mirrors the TS `RemoteImageFetchResult` (data instead of bytes).
public struct RemoteImageFetchResult: Equatable, Sendable {
  public var ok: Bool
  public var data: Data?
  public var mimeType: String?
  public var reason: String?
  public var status: Int?

  static func failure(_ reason: String, status: Int? = nil) -> RemoteImageFetchResult {
    RemoteImageFetchResult(ok: false, data: nil, mimeType: nil, reason: reason, status: status)
  }
}

public final class RemoteImageFetch: Sendable {
  public static let maxBytes = SharedLimits.remoteImageMaxBytes
  public static let maxRedirects = 3
  public static let timeout: TimeInterval = 20

  private let session: URLSession
  private let timeout: TimeInterval

  public init(configuration: URLSessionConfiguration = .ephemeral, timeout: TimeInterval = RemoteImageFetch.timeout) {
    let configuration = configuration
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    configuration.urlCache = nil
    configuration.timeoutIntervalForResource = timeout
    session = URLSession(configuration: configuration, delegate: NoRedirectsSessionDelegate(), delegateQueue: nil)
    self.timeout = timeout
  }

  public func fetch(_ rawURL: String) async -> RemoteImageFetchResult {
    let deadline = Date().addingTimeInterval(timeout)
    var current = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
    for _ in 0 ... Self.maxRedirects {
      if let rejection = RemoteImageURLPolicy.rejection(current) { return .failure(rejection.rawValue) }
      guard let url = URL(string: current) else { return .failure("invalid-url") }
      let remaining = deadline.timeIntervalSinceNow
      if remaining <= 0 { return .failure("timeout") }
      var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: remaining)
      request.httpMethod = "GET"
      request.setValue("image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1", forHTTPHeaderField: "Accept")
      var data = Data()
      let status: Int
      do {
        // FoundationNetworking (Windows) has no URLSession.bytes. The Mac stream is unchanged.
        #if canImport(FoundationNetworking)
        let (downloaded, response) = try await session.data(for: request)
        #else
        let (bytes, response) = try await session.bytes(for: request)
        #endif
        let http = response as? HTTPURLResponse
        status = http?.statusCode ?? 0
        if (300 ..< 400).contains(status) {
          guard let location = http?.value(forHTTPHeaderField: "Location"), let next = URL(string: location, relativeTo: url)?.absoluteURL else {
            return .failure("http-error", status: status)
          }
          current = next.absoluteString
          continue
        }
        guard (200 ..< 300).contains(status) else { return .failure("http-error", status: status) }
        if response.expectedContentLength > Int64(Self.maxBytes) { return .failure("too-large", status: status) }
        #if canImport(FoundationNetworking)
        if downloaded.count > Self.maxBytes { return .failure("too-large", status: status) }
        data = downloaded
        #else
        for try await byte in bytes {
          data.append(byte)
          if data.count > Self.maxBytes { return .failure("too-large", status: status) }
        }
        #endif
      } catch let error as URLError where error.code == .timedOut {
        return .failure("timeout")
      } catch {
        return .failure("network")
      }
      guard let mimeType = RemoteImageBytes.sniffMime(data) else { return .failure("not-image", status: status) }
      return RemoteImageFetchResult(ok: true, data: data, mimeType: mimeType, reason: nil, status: status)
    }
    return .failure("too-many-redirects")
  }
}
