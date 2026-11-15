import Foundation
import Network

/// One browse result as `LanServiceBrowser` reads it: the endpoint to dial and the TXT
/// metadata to recognise. `NWBrowser.Result` has no public initializer, so this is what a
/// test browser hands over in its place.
struct LanBrowseResult: Equatable, Sendable {
  let endpoint: NWEndpoint
  let metadata: NWBrowser.Result.Metadata

  init(endpoint: NWEndpoint, metadata: NWBrowser.Result.Metadata) {
    self.endpoint = endpoint
    self.metadata = metadata
  }

  init(_ result: NWBrowser.Result) {
    self.init(endpoint: result.endpoint, metadata: result.metadata)
  }
}

/// The Bonjour browse `LanServiceBrowser` drives. `NWLanBrowser` is the app's; a test passes
/// its own to surface browse results and lifecycle states without a network.
protocol LanBrowsing: AnyObject {
  var stateUpdateHandler: (@Sendable (NWBrowser.State) -> Void)? { get set }
  /// Called with the browser's current results and the ones this change removed.
  var resultsChangedHandler: (@Sendable (_ results: [LanBrowseResult], _ removed: [LanBrowseResult]) -> Void)? { get set }
  func start(queue: DispatchQueue)
  func cancel()
}

/// The `_poutine-sync._tcp` NWBrowser, over peer-to-peer (AWDL) as well as the local Wi-Fi.
final class NWLanBrowser: LanBrowsing {
  private let browser: NWBrowser

  init() {
    let descriptor = NWBrowser.Descriptor.bonjourWithTXTRecord(type: LanDiscovery.serviceType, domain: nil)
    // Discover peers over peer-to-peer (AWDL) as well as the local Wi-Fi, so a
    // pair can find each other with no shared router. The listener side enables
    // the same (see LanTcpSyncTransport.keepaliveTcpParameters).
    let parameters = NWParameters.tcp
    parameters.includePeerToPeer = true
    browser = NWBrowser(for: descriptor, using: parameters)
  }

  var stateUpdateHandler: (@Sendable (NWBrowser.State) -> Void)? {
    didSet { browser.stateUpdateHandler = stateUpdateHandler }
  }

  var resultsChangedHandler: (@Sendable ([LanBrowseResult], [LanBrowseResult]) -> Void)? {
    didSet {
      guard let handler = resultsChangedHandler else {
        browser.browseResultsChangedHandler = nil
        return
      }
      browser.browseResultsChangedHandler = { results, changes in
        let removed = changes.compactMap { change -> LanBrowseResult? in
          if case let .removed(result) = change { return LanBrowseResult(result) }
          return nil
        }
        handler(results.map(LanBrowseResult.init), removed)
      }
    }
  }

  func start(queue: DispatchQueue) { browser.start(queue: queue) }
  func cancel() { browser.cancel() }
}

/// Runs the browser's delayed work (the browse recheck, the removal grace). The app's runs it
/// on the browser's queue after a real delay; a test's runs it when the test moves its clock.
protocol LanBrowserScheduling {
  /// Runs `work` `seconds` from now; cancelling the returned item stops it.
  func schedule(after seconds: TimeInterval, _ work: @escaping @Sendable () -> Void) -> DispatchWorkItem
}

struct DispatchLanBrowserScheduler: LanBrowserScheduling {
  let queue: DispatchQueue

  func schedule(after seconds: TimeInterval, _ work: @escaping @Sendable () -> Void) -> DispatchWorkItem {
    let item = DispatchWorkItem(block: work)
    queue.asyncAfter(deadline: .now() + seconds, execute: item)
    return item
  }
}
