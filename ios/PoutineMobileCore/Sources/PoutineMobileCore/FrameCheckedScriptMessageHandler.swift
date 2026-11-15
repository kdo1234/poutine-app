import Foundation
import WebKit

/// The one way the app registers a `WKScriptMessageHandler` (SC2, SEC-1: native plugins serve
/// only the top-level app frame).
///
/// WebKit hands a content controller's handlers the messages of every frame in the web view,
/// and neither Capacitor's `bridge` handler (which dispatches every plugin call) nor a plugin's
/// own handler reads `frameInfo`. This proxy forwards a message only when it comes from the
/// main frame on one of the app's own origins (`capacitor://localhost`, or the dev server);
/// a sub-frame (a PDF preview) or any other origin is dropped.
///
/// It also holds its target weakly. A `WKUserContentController` retains every handler it is given,
/// and WebKit keeps the content controller alive past the web view, so a plugin that registered
/// itself was never freed when its iPad window closed (APP-5).
public final class FrameCheckedScriptMessageHandler: NSObject, WKScriptMessageHandler {
  public private(set) weak var target: WKScriptMessageHandler?
  private let appOrigins: [URL]

  public init(_ target: WKScriptMessageHandler, appOrigins: [URL]) {
    self.target = target
    self.appOrigins = appOrigins
  }

  public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard Self.isAppMainFrame(message.frameInfo, appOrigins: appOrigins) else { return }
    target?.userContentController(userContentController, didReceive: message)
  }

  @MainActor
  static func isAppMainFrame(_ frame: WKFrameInfo, appOrigins: [URL]) -> Bool {
    guard frame.isMainFrame else { return false }
    let origin = frame.securityOrigin
    return isAppOrigin(scheme: origin.protocol, host: origin.host, port: origin.port, appOrigins: appOrigins)
  }

  /// A `WKSecurityOrigin`'s parts against the app's origins; port 0 is the scheme's default.
  static func isAppOrigin(scheme: String, host: String, port: Int, appOrigins: [URL]) -> Bool {
    var components = URLComponents()
    components.scheme = scheme
    components.host = host
    components.port = port == 0 ? nil : port
    guard let url = components.url else { return false }
    return WebViewNavigationPolicy.isAppOrigin(url, appOrigins: appOrigins)
  }
}
