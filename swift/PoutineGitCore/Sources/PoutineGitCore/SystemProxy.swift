import Foundation
import Synchronization
#if canImport(CFNetwork)
import CFNetwork
#endif

/// The proxy the system settings name for a remote's URL (docs/technical-guide.md
/// "Corporate networks"). libgit2's own transport reads no system proxy, so on a managed
/// network (a fixed proxy, a PAC file, or an MDM global proxy on iOS) remote sync would try
/// to connect directly and fail. Resolved for every connect, so a Mac that moves between the
/// office and home takes the right route each round. SOCKS entries are skipped: libgit2
/// tunnels through an http proxy only.
public enum SystemProxy {
  /// Longest a PAC script may take before the connect goes direct.
  static let pacTimeout: TimeInterval = 10

  /// The `http://host:port` proxy for `remoteUrl`, or nil for a direct connection
  /// (no proxy, a non-http(s) remote such as a local bare repository, or a PAC that failed).
  public static func proxyUrl(for remoteUrl: String) -> String? {
    guard let url = URL(string: remoteUrl), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
    #if canImport(CFNetwork)
    guard let settings = CFNetworkCopySystemProxySettings()?.takeRetainedValue() else { return nil }
    let proxies = CFNetworkCopyProxiesForURL(url as CFURL, settings).takeRetainedValue() as? [[String: Any]] ?? []
    return firstProxy(in: proxies) { entry in pacProxies(for: url, entry: entry) }
    #else
    return nil
    #endif
  }

  #if canImport(CFNetwork)
  /// The first usable entry of a CFNetwork proxy list, in order. `None` before any proxy is a
  /// direct connection. A PAC entry is expanded once through `expandPac` (the script's answer
  /// for the URL); a PAC answer that names another PAC is not followed.
  static func firstProxy(in proxies: [[String: Any]], expandPac: ([String: Any]) -> [[String: Any]]) -> String? {
    let http: Set<String> = [kCFProxyTypeHTTP as String, kCFProxyTypeHTTPS as String]
    let pac: Set<String> = [kCFProxyTypeAutoConfigurationURL as String, kCFProxyTypeAutoConfigurationJavaScript as String]
    for entry in proxies {
      guard let type = entry[kCFProxyTypeKey as String] as? String else { continue }
      if type == kCFProxyTypeNone as String { return nil }
      if http.contains(type) {
        guard let host = entry[kCFProxyHostNameKey as String] as? String, !host.isEmpty,
              let port = (entry[kCFProxyPortNumberKey as String] as? NSNumber)?.intValue, port > 0 else { continue }
        return "http://\(host.contains(":") ? "[\(host)]" : host):\(port)"
      }
      if pac.contains(type), let found = firstProxy(in: expandPac(entry), expandPac: { _ in [] }) { return found }
    }
    return nil
  }
  #endif

  #if canImport(CFNetwork)
  private final class PacResult: Sendable {
    // isolation: PAC dictionaries are not Sendable; the callback writes them and the waiter reads them on this run loop, under `done`.
    nonisolated(unsafe) private var proxies: [[String: Any]] = []
    private let done = Mutex(false)

    var proxyList: [[String: Any]] { done.withLock { _ in proxies } }
    var isDone: Bool { done.withLock { $0 } }

    func finish(proxies: [[String: Any]]?) {
      done.withLock { done in
        if let proxies { self.proxies = proxies }
        done = true
      }
    }
  }

  /// Runs the PAC script (by URL or inline) for `url` on this thread's run loop, in a private
  /// mode, for at most `pacTimeout`. A failure or a timeout is an empty answer.
  private static func pacProxies(for url: URL, entry: [String: Any]) -> [[String: Any]] {
    let result = PacResult()
    var context = CFStreamClientContext(version: 0, info: Unmanaged.passUnretained(result).toOpaque(), retain: nil, release: nil, copyDescription: nil)
    let callback: CFProxyAutoConfigurationResultCallback = { info, proxies, error in
      let result = Unmanaged<PacResult>.fromOpaque(info).takeUnretainedValue()
      result.finish(proxies: error == nil ? (proxies as? [[String: Any]] ?? []) : nil)
      CFRunLoopStop(CFRunLoopGetCurrent())
    }
    let source: CFRunLoopSource
    if let script = entry[kCFProxyAutoConfigurationJavaScriptKey as String] as? String {
      source = CFNetworkExecuteProxyAutoConfigurationScript(script as CFString, url as CFURL, callback, &context)
    } else if let pac = entry[kCFProxyAutoConfigurationURLKey as String] as? URL {
      source = CFNetworkExecuteProxyAutoConfigurationURL(pac as CFURL, url as CFURL, callback, &context)
    } else {
      return []
    }
    let mode = CFRunLoopMode("app.poutine.system-proxy.pac" as CFString)
    let loop = CFRunLoopGetCurrent()
    CFRunLoopAddSource(loop, source, mode)
    defer { CFRunLoopRemoveSource(loop, source, mode) }
    let deadline = Date().addingTimeInterval(pacTimeout)
    while !result.isDone, Date() < deadline {
      _ = CFRunLoopRunInMode(mode, 0.25, true)
    }
    return result.isDone ? result.proxyList : []
  }
  #endif
}
