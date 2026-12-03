#if os(Windows)
import WinSDK
#elseif canImport(Darwin)
import Darwin
#else
import Glibc
#endif

#if canImport(Darwin)
private let datagramSocket = SOCK_DGRAM
#elseif !os(Windows)
private let datagramSocket = Int32(SOCK_DGRAM.rawValue)
#endif
import Foundation
import Synchronization
import Testing
@testable import PoutineSyncCore

/// L2 Wake-on-LAN: an iPhone wakes a sleeping Ethernet Mac. Tests only ever send to a
/// loopback socket — never a broadcast onto the real LAN.
@Suite(.serialized) struct WakeOnLanSuite {

  @Test func magicPacketIsSixFFsThenTheMACSixteenTimes() throws {
    let packet = try #require(WakeOnLan.magicPacket(mac: "AA-BB-CC-DD-EE-01"))
    #expect(packet.count == 102)
    #expect(Array(packet.prefix(6)) == [UInt8](repeating: 0xFF, count: 6))
    let mac: [UInt8] = [0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0x01]
    for repeatIndex in 0..<16 {
      let start = 6 + repeatIndex * 6
      #expect(Array(packet[start..<start + 6]) == mac)
    }
    #expect(WakeOnLan.magicPacket(mac: "ff:ff:ff:ff:ff:ff") == nil)
    #expect(WakeOnLan.magicPacket(mac: "not-a-mac") == nil)
  }

  @Test func waiterSendsThenRetriesDiscoveryUntilThePeerAnswers() async {
    let clock = FakeWakeClock()
    let sent = SentPackets()
    var rediscoveries = 0
    let waker = WakeOnLanWaker(
      send: { packet in sent.append(packet) },
      isReachable: { clock.now >= 7 },
      rediscover: { rediscoveries += 1 },
      now: { clock.now },
      sleep: { clock.advance($0) }
    )
    let outcome = await waker.wake(macs: ["aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:02"])
    guard case let .reachable(after) = outcome else {
      Issue.record("expected reachable, got \(outcome)")
      return
    }
    #expect(after >= 7 && after < 8)
    // A packet per MAC at 0 s and again at the 5 s resend.
    #expect(sent.count == 4)
    #expect(rediscoveries >= 2)
  }

  @Test func waiterGivesUpAfterTwentySeconds() async {
    let clock = FakeWakeClock()
    let sent = SentPackets()
    let waker = WakeOnLanWaker(
      send: { sent.append($0) },
      isReachable: { false },
      rediscover: {},
      now: { clock.now },
      sleep: { clock.advance($0) }
    )
    #expect(await waker.wake(macs: ["aa:bb:cc:dd:ee:01"]) == .timedOut)
    #expect(clock.now >= 20 && clock.now < 21)
    #expect(sent.count == 4) // 0, 5, 10, 15 s
    #expect(await waker.wake(macs: ["garbage"]) == .noEthernetAddress)
  }

  #if os(Windows)
  @Test func udpSenderDeliversTheMagicPacketToALoopbackSocket() throws {
    var startup = WSADATA()
    #expect(WSAStartup(0x0202, &startup) == 0)
    defer { WSACleanup() }
    let receiver = socket(AF_INET, SOCK_DGRAM, 0)
    #expect(receiver != INVALID_SOCKET)
    defer { closesocket(receiver) }
    var address = sockaddr_in()
    address.sin_family = ADDRESS_FAMILY(AF_INET)
    #expect(inet_pton(AF_INET, "127.0.0.1", &address.sin_addr) == 1)
    address.sin_port = 0
    var length = Int32(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(receiver, $0, length) == 0 && getsockname(receiver, $0, &length) == 0 }
    }
    #expect(bound)
    var timeoutMilliseconds: DWORD = 2000
    _ = withUnsafeBytes(of: &timeoutMilliseconds) {
      setsockopt(receiver, SOL_SOCKET, SO_RCVTIMEO, $0.baseAddress?.assumingMemoryBound(to: CChar.self), Int32($0.count))
    }
    let port = UInt16(bigEndian: address.sin_port)

    let packet = try #require(WakeOnLan.magicPacket(mac: "aa:bb:cc:dd:ee:01"))
    try WakeOnLanUDPSender(host: "127.0.0.1", ports: [port]).send(packet)

    var buffer = [UInt8](repeating: 0, count: 256)
    let received = buffer.withUnsafeMutableBytes {
      Int(recv(receiver, $0.baseAddress?.assumingMemoryBound(to: CChar.self), Int32($0.count), 0))
    }
    #expect(received == 102)
    #expect(Data(buffer.prefix(max(received, 0))) == packet)
  }
  #else
  @Test func udpSenderDeliversTheMagicPacketToALoopbackSocket() throws {
    let receiver = socket(AF_INET, datagramSocket, 0)
    #expect(receiver >= 0)
    defer { close(receiver) }
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    address.sin_port = 0
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(receiver, $0, length) == 0 && getsockname(receiver, $0, &length) == 0 }
    }
    #expect(bound)
    var timeout = timeval(tv_sec: 2, tv_usec: 0)
    setsockopt(receiver, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    let port = UInt16(bigEndian: address.sin_port)

    let packet = try #require(WakeOnLan.magicPacket(mac: "aa:bb:cc:dd:ee:01"))
    try WakeOnLanUDPSender(host: "127.0.0.1", ports: [port]).send(packet)

    var buffer = [UInt8](repeating: 0, count: 256)
    let received = recv(receiver, &buffer, buffer.count, 0)
    #expect(received == 102)
    #expect(Data(buffer.prefix(max(received, 0))) == packet)
  }
  #endif
}

private final class FakeWakeClock: Sendable {
  private let value = Mutex<TimeInterval>(0)
  var now: TimeInterval { value.withLock { $0 } }
  func advance(_ seconds: TimeInterval) { value.withLock { $0 += seconds } }
}

private final class SentPackets: Sendable {
  private let packets = Mutex<[Data]>([])
  func append(_ packet: Data) { packets.withLock { $0.append(packet) } }
  var count: Int { packets.withLock { $0.count } }
}
