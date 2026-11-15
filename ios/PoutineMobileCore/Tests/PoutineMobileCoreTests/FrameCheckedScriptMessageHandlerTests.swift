import Foundation
import Testing
import WebKit
@testable import PoutineMobileCore

private let appOrigins = ["capacitor://localhost", "http://localhost:5173"].compactMap(URL.init(string:))

/// SC2: the bridge and plugin handlers answer only the app's main frame, and closing an iPad
/// window still frees its plugin instances (APP-5).
@MainActor
@Suite struct FrameCheckedScriptMessageHandlerSuite {
  @Test func aSubFrameMessageNeverReachesThePlugin() {
    let plugin = FakePlugin()
    let handler = FrameCheckedScriptMessageHandler(plugin, appOrigins: appOrigins)
    let subFrame = FakeFrameInfo(isMainFrame: false)
    // WebKit's -[WKFrameInfo dealloc] expects the object it built itself, so the fake is never freed.
    _ = Unmanaged.passRetained(subFrame)

    handler.userContentController(WKUserContentController(), didReceive: FakeScriptMessage(frame: subFrame))

    #expect(plugin.received == 0)
  }

  @Test(arguments: [
    ("capacitor", "localhost", 0, true),
    ("CAPACITOR", "LOCALHOST", 0, true),
    ("http", "localhost", 5173, true),
    ("http", "localhost", 5174, false),
    ("https", "evil.example", 0, false),
    ("capacitor", "evil.example", 0, false),
    ("capacitor", "", 0, false),
    ("file", "", 0, false),
  ])
  func onlyTheAppsOwnOriginsCount(scheme: String, host: String, port: Int, expected: Bool) {
    #expect(FrameCheckedScriptMessageHandler.isAppOrigin(scheme: scheme, host: host, port: port, appOrigins: appOrigins) == expected)
  }

  @Test func theContentControllerDoesNotKeepThePluginAlive() {
    let controller = WKUserContentController()
    weak var released: FakePlugin?
    do {
      let plugin = FakePlugin()
      released = plugin
      controller.add(FrameCheckedScriptMessageHandler(plugin, appOrigins: appOrigins), name: "paperEditor")
      #expect(released != nil)
    }
    #expect(released == nil)
    controller.removeScriptMessageHandler(forName: "paperEditor")
  }

  @Test func registeringThePluginItselfWouldLeakIt() {
    // The behaviour the proxy exists for: the controller retains a handler added directly.
    let controller = WKUserContentController()
    weak var retained: FakePlugin?
    do {
      let plugin = FakePlugin()
      retained = plugin
      controller.add(plugin, name: "paperEditor")
    }
    #expect(retained != nil)
    controller.removeScriptMessageHandler(forName: "paperEditor")
  }
}

/// SC2 end to end in a real (windowless) web view: WebKit builds the frames and their security
/// origins, which a test can't. The page posts to the frame-checked "bridge" handler and then to
/// an unchecked "probe"; the probe's message arrives after every bridge message posted before it.
@MainActor
@Suite struct FrameCheckedScriptMessageHandlerWebViewSuite {
  private func bridgeMessages(page: String, baseURL: String, probes: Int) async throws -> [String] {
    let plugin = RecordingPlugin()
    let (probed, probe) = AsyncStream<String>.makeStream()
    let probeHandler = ProbeHandler(probe)
    let configuration = WKWebViewConfiguration()
    configuration.userContentController.add(FrameCheckedScriptMessageHandler(plugin, appOrigins: appOrigins), name: "bridge")
    configuration.userContentController.add(probeHandler, name: "probe")
    let webView = WKWebView(frame: .zero, configuration: configuration)
    defer {
      configuration.userContentController.removeAllScriptMessageHandlers()
      withExtendedLifetime(webView) {}
    }
    webView.loadHTMLString(page, baseURL: URL(string: baseURL))
    var seen = 0
    for await _ in probed {
      seen += 1
      if seen == probes { break }
    }
    return plugin.received
  }

  @Test func onlyTheMainFramesMessageReachesThePluginNotASubFrameOfTheSameOrigin() async throws {
    let subFrame = "<script>webkit.messageHandlers.bridge.postMessage('sub'); webkit.messageHandlers.probe.postMessage('sub')</script>"
    let page = """
    <iframe srcdoc="\(subFrame)" onload="webkit.messageHandlers.bridge.postMessage('main'); webkit.messageHandlers.probe.postMessage('main')"></iframe>
    """
    #expect(try await bridgeMessages(page: page, baseURL: "http://localhost:5173/", probes: 2) == ["main"])
  }

  @Test(arguments: ["https://evil.example/", "http://localhost:5174/"])
  func theMainFrameOfAnotherOriginNeverReachesThePlugin(baseURL: String) async throws {
    let page = "<script>webkit.messageHandlers.bridge.postMessage('main'); webkit.messageHandlers.probe.postMessage('main')</script>"
    #expect(try await bridgeMessages(page: page, baseURL: baseURL, probes: 1) == [])
  }
}

@MainActor
private final class RecordingPlugin: NSObject, WKScriptMessageHandler {
  var received: [String] = []
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    received.append(message.body as? String ?? "")
  }
}

private final class ProbeHandler: NSObject, WKScriptMessageHandler {
  private let probe: AsyncStream<String>.Continuation
  init(_ probe: AsyncStream<String>.Continuation) {
    self.probe = probe
  }
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    probe.yield(message.body as? String ?? "")
  }
}

private final class FakePlugin: NSObject, WKScriptMessageHandler {
  var received = 0
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    received += 1
  }
}

private final class FakeFrameInfo: WKFrameInfo {
  private let fakeIsMainFrame: Bool
  init(isMainFrame: Bool) {
    fakeIsMainFrame = isMainFrame
    super.init()
  }
  override var isMainFrame: Bool { fakeIsMainFrame }
}

private final class FakeScriptMessage: WKScriptMessage {
  private let fakeFrame: WKFrameInfo
  init(frame: WKFrameInfo) {
    fakeFrame = frame
    super.init()
  }
  override var frameInfo: WKFrameInfo { fakeFrame }
  override var name: String { "bridge" }
  override var body: Any { ["type": "message"] }
}
