import Foundation
import PoutineBluetoothSyncHelperCore

MacSyncAppleEdge.install()

// LAN (Wi-Fi / hotspot) sync helper. Drives `MacLanSyncService` — a thin adapter
// over the shared `LanTcpSyncTransport` — behind the stdio JSON protocol. Electron
// spawns this, passes the local device/repo id as launch arguments, and talks to
// it over stdin/stdout on the lan-sync channel. The helper owns the device's LAN
// identity (signing + agreement keys) in its own keychain.

func launchArgument(_ name: String) -> String? {
  let args = CommandLine.arguments
  guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
  return args[index + 1]
}

let codec = SyncHelperJSONCodec()
// Events stream from two sources — synchronous command responses and the
// transport's async sinks (discovery, pairing completion, peer connect) — so
// serialize stdout writes behind a lock to avoid interleaved lines.
let writeLock = NSLock()

func writeEvent(_ event: SyncHelperEvent) {
  writeLock.lock()
  defer { writeLock.unlock() }
  do {
    let data = try codec.encodeEvent(event)
    if let line = String(data: data, encoding: .utf8) {
      print(line)
      fflush(stdout)
    }
  } catch {
    let fallback = #"{"kind":"error","message":"Unable to encode helper event"}"#
    print(fallback)
    fflush(stdout)
  }
}

// Test-only overrides (process-level E2E): file-backed identity + trust store
// and no Bonjour. Unset in production (Electron never passes them).
let testEnvironment = HelperTestEnvironment()
let trustStore: HelperTrustStore = testEnvironment.trustDirectory.map { FileTrustedDeviceStore(directory: $0) } ?? KeychainTrustedDeviceStore(emit: { event in writeEvent(event) })
let identityStore = testEnvironment.trustDirectory.map { MacDeviceIdentityStore(testDirectory: $0) } ?? MacDeviceIdentityStore.keychain()
// One-shot: main asks for the lasting device id at boot, before it can configure the helper, and
// only on a Mac that set up sync (electron/deviceIdentity.ts): each is a Keychain item (KEYCHAIN-LAZY).
if CommandLine.arguments.contains("--device-id-load") {
  // The id is the whole answer on stdout (a one-shot run speaks no JSON protocol).
  do { FileHandle.standardOutput.write(Data(((try identityStore.loadDeviceId() ?? "") + "\n").utf8)); exit(0) } catch { exit(1) }
}
if let id = launchArgument("--device-id-save") {
  do { try identityStore.saveDeviceId(id); exit(0) } catch { exit(1) }
}
let localDeviceId = launchArgument("--device-id") ?? ""
let localRepoId = launchArgument("--repo-id") ?? "poutine-mobile-vault"
let repoPath = launchArgument("--repo-path") ?? ""
let deviceName = launchArgument("--device-name") ?? ""
// One sync context per mounted vault repo (multi-vault runtime): the launch
// --repo-path is the first; Electron mounts more with add_repo / remove_repo.
// Pairing-only mode (no repo) keeps a repo-less engine so the device stays pairable.
func makeLanService(repoPath: String, scope: String?, emit: @escaping @Sendable (SyncHelperEvent) -> Void) -> MacLanSyncService {
  MacLanSyncService(
    localDeviceId: localDeviceId,
    localRepoId: localRepoId,
    repoPath: repoPath,
    deviceName: deviceName,
    identityStore: identityStore,
    trustStore: trustStore,
    // Synchronous paired-peer list for the connection manager's background-sync
    // callbacks and discovery tag matching (they can't await the async trust store).
    backgroundPeers: { trustStore.activePairedDevicesSync() },
    trustStoreSync: { try trustStore.trustStoreSync() },
    advertisesBonjour: !testEnvironment.bonjourDisabled,
    bonjourInstanceScope: scope,
    backgroundSyncDelay: testEnvironment.backgroundSyncDelay,
    emit: emit
  )
}

let registry = HelperRepoRegistry(
  initialRepoPath: repoPath,
  makeContext: { path, scope, emit in
    HelperRepoServices(
      service: makeLanService(repoPath: path, scope: scope, emit: emit),
      // Remote Sync for this vault's repository: one shared main on its git remote.
      remoteService: MacRemoteGitSyncService(
        localDeviceId: localDeviceId,
        localRepoId: localRepoId,
        repoPath: path,
        deviceName: deviceName,
        emit: emit
      )
    )
  },
  makePairingOnly: { emit in makeLanService(repoPath: "", scope: nil, emit: emit) },
  emit: { event in writeEvent(event) }
)
// The read loop never waits for a command (see HelperCommandPump): commands run in
// order on a child task, and a draft-flush ack or a long sync runs beside them.
let pump = HelperCommandPump()
let handler = SyncHelperCommandHandler(trustStore: trustStore, registry: registry, background: pump, emit: { event in writeEvent(event) })

writeEvent(SyncHelperEvent(kind: .ready, message: "Poutine LAN sync helper ready"))

async let pumping: Void = pump.run()
while let line = readLine() {
  guard let data = line.data(using: .utf8) else {
    writeEvent(SyncHelperEvent(kind: .error, message: "Command was not UTF-8", errorClass: .other))
    continue
  }
  do {
    let command = try codec.decodeCommand(data)
    pump.submit(command.command) {
      for event in await handler.handle(command) {
        writeEvent(event)
      }
    }
  } catch {
    writeEvent(SyncHelperEvent(kind: .error, message: String(describing: error), errorClass: .other))
  }
}
// stdin closed: main is gone, so no hold will be granted and nothing else writes the vault.
MacQueueHoldGrants.shared.close()
pump.finish()
await pumping
