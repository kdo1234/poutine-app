import Foundation
import Synchronization
import Testing
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// Collects paired peers written by a transport's `pairingTrustUpdater`.
private actor TrustCollector {
  private(set) var devices: [PairedDevice] = []
  private(set) var sessionIds: [String] = []
  func add(_ device: PairedDevice, _ sessionId: String) {
    devices.append(device)
    sessionIds.append(sessionId)
  }
}

private struct PairingPeer {
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let id: String
  let name: String
}

/// Its waits end on events (`LanWaitClock.eventsOnly`): a loaded machine (a concurrent Swift
/// run) cannot time a pairing out; every refusal is a signed reply or a close.
/// The progress lines a transport reported, split by kind: pairing progress and plain progress.
private final class PairingProgressLines: Sendable {
  private struct State: Sendable {
    var pairingLines: [String] = []
    var plainLines: [String] = []
  }

  private let state = Mutex(State())

  func record(_ kind: LanTcpSyncTransport.EventKind, _ message: String?) {
    state.withLock { state in
      switch kind {
      case .pairingProgress: state.pairingLines.append(message ?? "")
      case .progress: state.plainLines.append(message ?? "")
      default: break
      }
    }
  }

  var pairing: [String] { state.withLock { $0.pairingLines } }
  var plain: [String] { state.withLock { $0.plainLines } }
}

private func makePairingTransport(_ peer: PairingPeer, tmp: URL) -> LanTcpSyncTransport {
  let transport = LanTcpSyncTransport(
    configuration: .init(waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent("\(peer.id)-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault",
    localDeviceId: peer.id,
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { peer.signing },
    keyAgreementPrivateKeyProvider: { peer.agreement }
  )
  transport.localPairingDeviceName = peer.name
  return transport
}

private func makePairingTempDirectory(_ prefix: String) throws -> URL {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
  return tmp
}

private func makeTrustingPairingTransports(tmp: URL) -> (
  advertiser: PairingPeer,
  responder: PairingPeer,
  advertiserTrust: TrustCollector,
  responderTrust: TrustCollector,
  advertiserTransport: LanTcpSyncTransport,
  responderTransport: LanTcpSyncTransport
) {
  let advertiser = PairingPeer(id: "advertiser", name: "Mac")
  let responder = PairingPeer(id: "responder", name: "iPhone")
  let advertiserTrust = TrustCollector()
  let responderTrust = TrustCollector()

  let advertiserTransport = makePairingTransport(advertiser, tmp: tmp)
  advertiserTransport.pairingTrustUpdater = { device, sessionId in await advertiserTrust.add(device, sessionId) }
  let responderTransport = makePairingTransport(responder, tmp: tmp)
  responderTransport.pairingTrustUpdater = { device, sessionId in await responderTrust.add(device, sessionId) }

  return (advertiser, responder, advertiserTrust, responderTrust, advertiserTransport, responderTransport)
}

/// A different, valid pairing code (the right one's typo-free sibling).
private func wrongCode(than code: String) -> String {
  var other = PairingCode.generate()
  while other == code { other = PairingCode.generate() }
  return other
}

private func rejectionMessage(_ error: Error) -> String? {
  if case BluetoothPairingError.pairingRejected(let message) = error { return message }
  return nil
}

extension LanTcpSyncTransport {
  /// Loopback stand-in for Bonjour: the scanner finds the advertiser by the locator its code makes,
  /// so the endpoint is stored under that locator, then the handshake runs.
  func pairAtLoopback(port: UInt16, credential: PairingCredential) async throws -> PairedDevice {
    let locator = try #require(PairingLocator.token(code: credential.code))
    setEndpoint(host: "127.0.0.1", port: port, for: PairingLocator.endpointKey(token: locator))
    return try await pair(credential: credential)
  }
}

@Suite(.serialized)
struct LanPairingSuite {
  /// SYNC-CLASS-2: a pairing code that cannot be advertised (no listener yet) is an
  /// `advertiseFailed` event, which ends the pairing session; a plain re-advertise failing is
  /// an error of class other.
  @Test func pairingAdvertiseWithoutAListenerIsAnAdvertiseFailure() async throws {
    let tmp = try makePairingTempDirectory("lan-advertise-fail")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let transport = makePairingTransport(PairingPeer(id: "advertiser", name: "Mac"), tmp: tmp)
    let advertised = try transport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
    let (stream, continuation) = AsyncStream<String>.makeStream()
    transport.eventSink = { kind, _, _ in
      switch kind {
      case .advertiseFailed: continuation.yield("advertiseFailed")
      case .error(let errorClass): continuation.yield("error \(errorClass.rawValue)")
      default: break
      }
    }
    transport.advertiseBonjour(deviceName: "Mac", pairing: advertised)
    transport.advertiseBonjour(deviceName: "Mac")
    var kinds = stream.makeAsyncIterator()
    #expect(await kinds.next() == "advertiseFailed")
    #expect(await kinds.next() == "error other")
    transport.stop()
  }

  /// Full v2 handshake over loopback TCP from a scanned QR invitation: the responder
  /// ends up trusting the advertiser and vice versa, with the correct signing +
  /// key-agreement keys.
  @Test func lanQrPairingEstablishesMutualTrust() async throws {
    let tmp = try makePairingTempDirectory("lan-pairing")
    defer { try? FileManager.default.removeItem(at: tmp) }

    let fixture = makeTrustingPairingTransports(tmp: tmp)
    let advertiser = fixture.advertiser
    let responder = fixture.responder
    let advertiserTrust = fixture.advertiserTrust
    let responderTrust = fixture.responderTrust
    let advertiserTransport = fixture.advertiserTransport
    let responderTransport = fixture.responderTransport
    let pairedSignal = TrustCollector()
    advertiserTransport.onPaired = { device, sessionId in Task { await pairedSignal.add(device, sessionId) } }

    let port = try await advertiserTransport.startListener()

    let advertised = try advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
    let invitation = try #require(PairingInvitation(identity: advertised))
    // What the scanner reads off the QR code.
    let scanned = try PairingCredential.parse(invitation.uri)

    // The advertiser's identity reaches the scanner only in the sealed offer, never in Bonjour.
    let pairedAdvertiser = try await responderTransport.pairAtLoopback(port: port, credential: scanned)

    #expect(pairedAdvertiser.id == advertiser.id)
    #expect(pairedAdvertiser.publicKey == advertiser.signing.publicKey.rawRepresentation)
    #expect(pairedAdvertiser.keyAgreementPublicKey == advertiser.agreement.publicKey.rawRepresentation)

    let responderDevices = await responderTrust.devices
    #expect(responderDevices.count == 1)
    #expect(responderDevices.first?.id == advertiser.id)

    // The advertiser pins the responder when its passive session reads the completion, after
    // the responder's pair() has returned: wait for it instead of a fixed moment.
    #expect(await waitUntil {
      let trusted = await advertiserTrust.devices.count
      let signalled = await pairedSignal.devices.count
      return trusted == 1 && signalled == 1
    })
    let advertiserDevices = await advertiserTrust.devices
    #expect(advertiserDevices.count == 1)
    #expect(advertiserDevices.first?.id == responder.id)
    #expect(advertiserDevices.first?.publicKey == responder.signing.publicKey.rawRepresentation)
    let pairedDevices = await pairedSignal.devices
    #expect(pairedDevices.first?.id == responder.id)

    // Each side pinned the other's SECRET tag key (not derivable from anything the
    // pairing-mode TXT shows), so each recognises the other's advertised tag afterwards.
    let advertiserTag = try #require(advertiserTransport.advertisementTxtRecord(deviceName: advertiser.name)["tag"])
    let responderTag = try #require(responderTransport.advertisementTxtRecord(deviceName: responder.name)["tag"])
    #expect(pairedAdvertiser.tagKey == LanDiscoveryTag.ownKeyData(agreementPrivateKey: advertiser.agreement, generation: 0))
    #expect(advertiserDevices.first?.tagKey == LanDiscoveryTag.ownKeyData(agreementPrivateKey: responder.agreement, generation: 0))
    func seen(_ tag: String, by trusted: [PairedDevice]) -> String? {
      LanDiscovery.recognise(LanDiscovery.RawAdvertisement(protocolVersion: LanDiscovery.protocolVersion, tag: tag),
                             candidates: trusted, localVaultId: nil)?.deviceId
    }
    #expect(seen(advertiserTag, by: responderDevices) == advertiser.id)
    #expect(seen(responderTag, by: advertiserDevices) == responder.id)

    advertiserTransport.stop()
    responderTransport.stop()
  }

  /// The no-camera fallback: the same secret typed (lower case, grouped) pairs too.
  @Test func lanTypedCodePairingEstablishesMutualTrust() async throws {
    let tmp = try makePairingTempDirectory("lan-pairing-typed")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let fixture = makeTrustingPairingTransports(tmp: tmp)
    let port = try await fixture.advertiserTransport.startListener()

    let advertised = try fixture.advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
    let typed = PairingCode.grouped(try #require(advertised.pairingCode)).lowercased()
    // The pairing handshake's progress is typed as pairing (the Mac helper keeps it device-level
    // by this kind, never by its text).
    let lines = PairingProgressLines()
    fixture.responderTransport.eventSink = { kind, _, message in lines.record(kind, message) }
    let paired = try await fixture.responderTransport.pairAtLoopback(port: port, credential: try PairingCredential.parse(typed))
    #expect(paired.id == fixture.advertiser.id)
    #expect(lines.pairing.contains { $0.hasPrefix("Pairing: dialing") })
    #expect(lines.pairing.contains { $0.hasPrefix("Pairing: connection open") })
    #expect(lines.plain.isEmpty)
    let advertiserTrust = fixture.advertiserTrust
    let responderId = fixture.responder.id
    #expect(await waitUntil { await advertiserTrust.devices.map(\.id) == [responderId] })

    fixture.advertiserTransport.stop()
    fixture.responderTransport.stop()
  }

  /// A wrong secret must fail: its locator names no live session, so the advertiser sends no
  /// offer (a wrong code learns nothing, not even a name), and no trust is established.
  @Test func lanPairingRejectsWrongCode() async throws {
    let tmp = try makePairingTempDirectory("lan-pairing-bad")
    defer { try? FileManager.default.removeItem(at: tmp) }

    let fixture = makeTrustingPairingTransports(tmp: tmp)
    let advertiser = fixture.advertiser
    let advertiserTransport = fixture.advertiserTransport
    let responderTransport = fixture.responderTransport

    let port = try await advertiserTransport.startListener()

    let advertised = try advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)

    var rejected: String?
    do {
      _ = try await responderTransport.pairAtLoopback(port: port, credential: .typedCode(wrongCode(than: try #require(advertised.pairingCode))))
    } catch {
      rejected = (error as? LocalizedError)?.errorDescription
    }
    #expect(rejected == BluetoothPairingError.pairingSessionExpired.errorDescription)

    try await Task.sleep(nanoseconds: 200_000_000)
    #expect(await fixture.advertiserTrust.devices.isEmpty)
    #expect(await fixture.responderTrust.devices.isEmpty)

    advertiserTransport.stop()
    responderTransport.stop()
  }

  /// Man in the middle: someone who saw the code (the QR) answers the locator with its own
  /// keys. The fingerprint check on the opened offer fails before anything is sent.
  @Test func lanPairingRejectsFingerprintMismatchBeforeSendingAnything() async throws {
    let tmp = try makePairingTempDirectory("lan-pairing-mitm")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let fixture = makeTrustingPairingTransports(tmp: tmp)
    let advertised = try fixture.advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
    let invitation = try #require(PairingInvitation(identity: advertised))

    let impostorPeer = PairingPeer(id: fixture.advertiser.id, name: "Impostor")
    let impostorTransport = makePairingTransport(impostorPeer, tmp: tmp)
    _ = try impostorTransport.beginPairing(pairingSessionId: advertised.pairingSessionId ?? "", nonce: advertised.nonce ?? "", pairingCode: try #require(advertised.pairingCode))
    let impostorPort = try await impostorTransport.startListener()
    await #expect(throws: BluetoothPairingError.fingerprintMismatch) {
      _ = try await fixture.responderTransport.pairAtLoopback(port: impostorPort, credential: .invitation(invitation))
    }
    #expect(await fixture.responderTrust.devices.isEmpty)
    impostorTransport.stop()
    fixture.advertiserTransport.stop()
    fixture.responderTransport.stop()
  }

  /// Single use + expiry: a QR that already paired, or one whose session was withdrawn
  /// (expired / dismissed), is refused with the "expired or already used" message.
  @Test func lanPairingRejectsReusedAndExpiredSessions() async throws {
    let tmp = try makePairingTempDirectory("lan-pairing-reuse")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let fixture = makeTrustingPairingTransports(tmp: tmp)
    let port = try await fixture.advertiserTransport.startListener()

    let advertised = try fixture.advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
    let scanned = PairingCredential.invitation(try #require(PairingInvitation(identity: advertised)))
    _ = try await fixture.responderTransport.pairAtLoopback(port: port, credential: scanned)

    var reuse: String?
    do { _ = try await fixture.responderTransport.pairAtLoopback(port: port, credential: scanned) } catch { reuse = (error as? LocalizedError)?.errorDescription }
    #expect(reuse == BluetoothPairingError.pairingSessionExpired.errorDescription)

    let next = try fixture.advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
    fixture.advertiserTransport.stopPairing() // the code was dismissed or timed out
    var expired: String?
    do { _ = try await fixture.responderTransport.pairAtLoopback(port: port, credential: .typedCode(try #require(next.pairingCode))) } catch { expired = (error as? LocalizedError)?.errorDescription }
    #expect(expired == BluetoothPairingError.pairingSessionExpired.errorDescription)

    fixture.advertiserTransport.stop()
    fixture.responderTransport.stop()
  }

  /// Re-advertising the live session (foreground re-fire) keeps the code on screen
  /// valid; a new session gets a new code.
  @Test func lanReadvertisingTheLiveSessionKeepsItsCode() throws {
    let tmp = try makePairingTempDirectory("lan-pairing-readvertise")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let fixture = makeTrustingPairingTransports(tmp: tmp)
    let sessionId = UUID().uuidString
    let nonce = UUID().uuidString
    let first = try fixture.advertiserTransport.beginPairing(pairingSessionId: sessionId, nonce: nonce)
    let again = try fixture.advertiserTransport.beginPairing(pairingSessionId: sessionId, nonce: nonce)
    #expect(again.pairingCode == first.pairingCode)
    #expect(again.keyAgreementPublicKey == first.keyAgreementPublicKey)
    let next = try fixture.advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: nonce)
    #expect(next.pairingCode != first.pairingCode)
    fixture.advertiserTransport.stop()
  }

  /// A wrong code gets no offer, so it can neither guess its way to the keys nor burn the live
  /// session: the correct code still pairs after any number of wrong ones.
  @Test func lanPairingWrongCodesGetNoOfferAndDoNotBurnTheSession() async throws {
    let tmp = try makePairingTempDirectory("lan-pairing-throttle")
    defer { try? FileManager.default.removeItem(at: tmp) }

    let advertiser = PairingPeer(id: "advertiser", name: "Mac")
    let responder = PairingPeer(id: "responder", name: "iPhone")
    let advertiserTrust = TrustCollector()

    let advertiserTransport = makePairingTransport(advertiser, tmp: tmp)
    advertiserTransport.pairingTrustUpdater = { device, sessionId in await advertiserTrust.add(device, sessionId) }
    let responderTransport = makePairingTransport(responder, tmp: tmp)

    let port = try await advertiserTransport.startListener()
    let advertised = try advertiserTransport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
    let correct = try #require(advertised.pairingCode)

    for i in 0 ..< 6 {
      let attackerTransport = makePairingTransport(PairingPeer(id: "attacker-\(i)", name: "X"), tmp: tmp)
      await #expect(throws: (any Error).self) {
        _ = try await attackerTransport.pairAtLoopback(port: port, credential: .typedCode(wrongCode(than: correct)))
      }
      attackerTransport.stop()
    }
    #expect(await advertiserTrust.devices.isEmpty)

    let paired = try await responderTransport.pairAtLoopback(port: port, credential: .typedCode(correct))
    #expect(paired.id == advertiser.id)

    advertiserTransport.stop()
    responderTransport.stop()
  }
}
