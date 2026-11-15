// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// APP-5: on iOS every scene (iPad window) has its own bridge and plugin instances, and a
// plugin's load() runs once per bridge. What exists once per process must have one owner.
// The owners themselves are unit-tested in PoutineMobileCore (LanSyncRuntimeSuite,
// AudioSessionOwnerSuite); these guard the wiring the simulator can't unit-test.
const plugins = 'ios/PoutinePlugins/Sources/PoutinePlugins'
const processOwnersPath = `${plugins}/PoutineProcessOwners.swift`
const vaultPluginPath = `${plugins}/PoutineVaultPlugin.swift`
const mlxPluginPath = `${plugins}/PoutineMLXPlugin.swift`
const speechPluginPath = `${plugins}/PoutineSpeechPlugin.swift`
const quickCapturePath = `${plugins}/QuickCaptureRuntime.swift`
const lanRuntimePath = `${plugins}/PoutineLanSyncRuntime.swift`
const listeningRuntimePath = `${plugins}/ListeningPlayerRuntime.swift`
const listeningPluginPath = `${plugins}/PoutineListeningPlayerPlugin.swift`

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

/** The body of `load()` in a plugin source (to the next `func`/`deinit`). */
function loadBody(source: string): string {
  const start = source.search(/override (?:public )?func load\(\)|public override func load\(\)/u)
  if (start < 0) return ''
  const rest = source.slice(start + 1)
  const end = rest.search(/\n\s*(?:deinit|(?:@objc\s+)?(?:public |private |fileprivate |internal )?(?:static )?func )/u)
  return end < 0 ? rest : rest.slice(0, end)
}

describe('iOS per-process owners (APP-5)', () => {
  it('installs the write-queue drain and the MLX unload once at launch', async () => {
    const owners = await read(processOwnersPath)
    expect(owners).toMatch(/PoutineVaultWriteDrain\.installAtLaunch\(\)/u)
    expect(owners).toMatch(/PoutineMLXModels\.installAtLaunch\(\)/u)
  })

  it('refuses a restore while a sync is active from the sync lock, inside the restore job', async () => {
    const vault = await read(vaultPluginPath)
    // VaultRestoreSyncGuard (PoutineMobileCore, tested there) checks the vault's sync lock in
    // the restore's exclusive queue job. Sync notifications are no source for it: only the
    // never-started Bluetooth transport posted them, so the refusal never fired.
    expect(vault).toMatch(/VaultRestoreSyncGuard\.run\(root: root\)/u)
    expect(vault).not.toMatch(/MobileRuntimeSyncNotifications/u)
  })

  it('never drains the write queues or unloads models from a plugin load()', async () => {
    const [vault, mlx] = await Promise.all([read(vaultPluginPath), read(mlxPluginPath)])
    expect(loadBody(vault)).not.toMatch(/drainAll|didEnterBackgroundNotification/u)
    expect(loadBody(mlx)).not.toMatch(/didReceiveMemoryWarningNotification|unloadModels/u)
    // Restore state is the process's, not one window's.
    expect(vault).not.toMatch(/private var (?:restoreInProgress|syncInProgress) = /u)
  })

  it('sends every MLX model state change to every window', async () => {
    const mlx = await read(mlxPluginPath)
    // The one notifyListeners for it is the fan-out subscriber, not the method that changed it.
    expect(mlx.match(/notifyListeners\("modelStateChanged"/gu)).toHaveLength(1)
    expect(loadBody(mlx)).toMatch(/PoutineMLXModels\.events\.subscribe/u)
  })

  it('makes every microphone user claim the one per-process audio session', async () => {
    const [speech, quickCapture] = await Promise.all([read(speechPluginPath), read(quickCapturePath)])
    expect(speech).toMatch(/claimMicrophone\(\.recording/u)
    expect(speech).toMatch(/claimMicrophone\(\.streaming/u)
    expect(quickCapture).toMatch(/AudioSessionOwner\.shared\.claim\([^)]*\.quickCapture\)/u)
    // A window deactivates the shared audio session only through the ownership check
    // (plus its own teardown in deinit, which runs only while it holds the microphone).
    const deactivations = [...speech.matchAll(/setActive\(false/gu)]
    expect(deactivations).toHaveLength(2)
    expect(speech).toMatch(/guard microphone\.mayDeactivateSession\(microphoneClaimant\) else \{ return \}\s*try\? AVAudioSession\.sharedInstance\(\)\.setActive\(false/u)
    expect(speech).toMatch(/guard AudioSessionOwner\.shared\.holds\(microphoneClaimant\) else \{ return \}[\s\S]*?setActive\(false/u)
  })

  it('plays Learn listening only while it holds the one audio session, and yields to a recording', async () => {
    const [runtime, plugin] = await Promise.all([read(listeningRuntimePath), read(listeningPluginPath)])
    // Audio starts only after the player claimed the session for playback.
    expect(runtime).toMatch(/AudioSessionOwner\.shared\.claim\(playbackClaimant, kind: \.playback\)/u)
    expect(runtime).toMatch(/guard claimPlayback\(\) else \{[\s\S]*?\}\s*let segment = [^\n]*\n\s*driver\.start\(/u)
    expect(runtime).toMatch(/guard claimPlayback\(\) else \{[\s\S]*?\}\s*driver\.resume\(\)/u)
    // The category is set and the session activated only through the claim (one activateSession).
    expect([...runtime.matchAll(/setCategory\(/gu)]).toHaveLength(1)
    expect([...runtime.matchAll(/\bactivateSession\(\)/gu)].length).toBe(2) // its definition and claimPlayback's call
    // It deactivates the session only through the ownership check, and releases its claim on stop.
    expect(runtime).toMatch(/guard AudioSessionOwner\.shared\.mayDeactivateSession\(playbackClaimant\) else \{ return \}[\s\S]*?setActive\(false/u)
    expect([...runtime.matchAll(/setActive\(false/gu)]).toHaveLength(1)
    expect(runtime).toMatch(/AudioSessionOwner\.shared\.release\(playbackClaimant\)/u)
    // A recording that takes the session pauses the player.
    expect(runtime).toMatch(/AudioSessionOwner\.shared\.events\.subscribe[\s\S]*?usesMicrophone[\s\S]*?audioSessionTaken\(\)/u)
    // Each window's plugin acts for its own claim and hears every change.
    expect(plugin).toMatch(/runtime\.load\([^)]*claimant: claimant\)/u)
    expect(plugin).toMatch(/runtime\.command\(command, claimant: claimant\)/u)
    expect(loadBody(plugin)).toMatch(/AudioSessionOwner\.shared\.events\.subscribe[\s\S]*?notifyListeners\("audioSessionState"/u)
    expect(plugin).toMatch(/call\.reject\(busy\.localizedDescription, code: ErrorCode\.audioSessionBusy\)/u)
  })

  it('never lets a web view content controller retain a plugin (closing a window frees it)', async () => {
    const { readdir } = await import('node:fs/promises')
    const files = (await readdir(join(repoRoot, plugins))).filter((name) => name.endsWith('.swift'))
    for (const file of files) {
      const source = await read(`${plugins}/${file}`)
      expect(source, file).not.toMatch(/userContentController\.add\(self\b/u)
      expect(source, file).not.toMatch(/\?\.add\(self, name:/u)
    }
  })

  it('schedules automatic LAN sync natively: the primary engine drives it', async () => {
    const runtime = await read(lanRuntimePath)
    expect(runtime).not.toMatch(/drivesBackgroundSync: false/u)
    expect(runtime).toMatch(/autoSyncAllowed:/u)
  })
})
