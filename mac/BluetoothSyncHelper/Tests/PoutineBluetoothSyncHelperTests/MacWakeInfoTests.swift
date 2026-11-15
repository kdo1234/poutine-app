import Foundation
import PoutineSyncCore
import Synchronization
import Testing
@testable import PoutineBluetoothSyncHelperCore

// L2: the Mac shares its Ethernet MACs (Wake-on-LAN) with paired devices, reports a
// peer's authenticated wake info to Electron (the APNs sender keeps iPhone tokens), and
// includes it in the paired-device list.

@Test func macWakeInfoKeepsOnlyEthernetInterfaces() {
  let interfaces = [
    MacNetworkInterface(bsdName: "en0", type: "IEEE80211", hardwareAddress: "11:22:33:44:55:66"),
    MacNetworkInterface(bsdName: "en1", type: "Ethernet", hardwareAddress: "AA:BB:CC:DD:EE:01"),
    MacNetworkInterface(bsdName: "bridge0", type: "Bridge", hardwareAddress: "aa:bb:cc:dd:ee:02"),
    MacNetworkInterface(bsdName: "en5", type: "Ethernet", hardwareAddress: nil),
    MacNetworkInterface(bsdName: "en6", type: "Ethernet", hardwareAddress: "aa:bb:cc:dd:ee:01"),
  ]
  #expect(MacWakeInfo.ethernetMACs(from: interfaces) == ["aa:bb:cc:dd:ee:01"])
  #expect(MacWakeInfo.wakeInfo(from: interfaces)?.ethernetMACs == ["aa:bb:cc:dd:ee:01"])
  #expect(MacWakeInfo.wakeInfo(from: [interfaces[0]]) == nil) // Wi-Fi only: nothing to share
}

@Test func helperMapsPeerWakeInfoEvent() {
  let box = EventCollector()
  let info = DeviceWakeInfo(apnsToken: String(repeating: "ab", count: 32), apnsTopic: "app.poutine.ios", apnsEnvironment: "development")
  MacLanSyncService.map(.peerWakeInfo(deviceId: "iphone", info: info), emit: { box.append($0) })
  let events = box.snapshot()
  #expect(events.count == 1)
  #expect(events.first?.kind == .peerWakeInfo)
  #expect(events.first?.device?.id == "iphone")
  #expect(events.first?.wake == info)
}

@Test func helperMapsPendingPeersEvent() {
  let box = EventCollector()
  MacLanSyncService.map(.pendingPeersChanged(deviceIds: ["ipad", "iphone"]), emit: { box.append($0) })
  #expect(box.snapshot().first?.kind == .peersPending)
  #expect(box.snapshot().first?.deviceIds == ["ipad", "iphone"])
}

/// Z13: a Local Network denial reaches the renderer as a transport error with the permission code.
@Test func helperMapsLocalNetworkDenial() {
  let box = EventCollector()
  MacLanSyncService.map(.localNetworkDenied, emit: { box.append($0) })
  #expect(box.snapshot().first?.kind == .syncTransportError)
  #expect(box.snapshot().first?.errorCode == "permission-local-network")
}

@Test func peerWakeInfoIsDeviceLevelAndPendingPeersAreRepoScoped() {
  #expect(HelperRepoRegistry.deviceLevelEventKinds.contains(.peerWakeInfo))
  #expect(!HelperRepoRegistry.deviceLevelEventKinds.contains(.peersPending))
}

private final class EventCollector: Sendable {
  private let events = Mutex<[SyncHelperEvent]>([])
  func append(_ event: SyncHelperEvent) { events.withLock { $0.append(event) } }
  func snapshot() -> [SyncHelperEvent] { events.withLock { $0 } }
}
