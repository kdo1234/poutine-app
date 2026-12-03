// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { slashPath } from '../domain/vaultPathIdentity'

/**
 * Every network service subscribes to the one reachability owner (src/domain/networkReachability.ts,
 * D2 V9) or is exempt here with a reason. A source file that makes an HTTP request and is in neither
 * list fails, so a new network service has to choose.
 */
const subscribers = [
  'electron/trackerRelay.ts',
  'src/services/modelRequestHttp.ts',
  'src/services/peopleDirectory.ts',
  'src/services/ollamaModelManager.ts',
  'src/components/useMlxModels.ts',
  'src/app/lanNativeSyncBoot.ts',
  'electron/components/componentFetch.ts',
]

const viaOwner = (file: string) => /from '[./]*(src\/)?(domain\/)?networkReachability'/.test(readFileSync(file, 'utf8'))

const exempt: Record<string, string> = {
  'electron/providerRelay.ts': 'main side of the provider relay: the renderer caller (aiCore, httpRetry) already stops on offline',
  'electron/localModelRelay.ts': 'main side of the Ollama and MLX relay: the renderer caller (fetchServer) reports answered and failed requests to the reachability owner',
  'src/services/providerRelayClient.ts': 'calls main over IPC; the provider call it serves goes through aiCore',
  'src/services/trackerMirror/trackerHttp.ts': 'tracker calls go through the tracker relay in main, which asks the owner',
  'electron/fetchOnlySession.ts': "main's fetch-only session and its redirect-free requests, on behalf of the callers listed here",
  'electron/testFixtures/componentFixtures.ts': 'test fixture',
  'src/test/liveTrackerHarness.ts': 'test harness',
  'electron/components/ollamaModels.ts': 'main side of the model pull; the renderer pull waits first (ollamaModelManager)',
  'electron/components/componentInstaller.ts': 'user-started component install in Settings; reports its own failure (follow-up in the ledger)',
  'electron/mcpOAuth.ts': 'user-started sign-in in a browser window; reports its own failure',
  'electron/addedMcpServers.ts': 'user-started MCP connect; reports its own failure',
  'electron/secretIpc.ts': 'user-started secret validation; reports its own failure',
  'electron/runMcpServerCredentials.ts': 'user-started MCP sign-in and its token refresh; reports its own failure',
  'src/services/readModel/client/schemeFetchTransport.ts': 'app:// scheme: this device',
  'src/services/readModel/client/queryCache.ts': 'app:// scheme: this device',
  'src/components/useDocsLoader.ts': 'bundled docs on this device',
  'src/components/markdownAssetManager.ts': 'vault and blob files on this device',
  'src/components/AcknowledgementsSettings.tsx': 'bundled licence text on this device',
  'src/components/AssistantChatRuntime.tsx': 'model calls run through aiCore / aiProviders',
  'src/learn/kernel/kernel.worker.ts': 'Learn kernel, network blocked',
  'src/learn/kernel/kernelNetworkBlock.ts': 'Learn kernel, network blocked',
}

const requestPattern = /\bfetch\(|net\.fetch\(|net\.request\(|XMLHttpRequest/

/** Source files under `dir` that make an HTTP request. Paths stay slash-separated, as the lists above are (PORT-1). */
function requestingFilesIn(dir: string, found: string[]) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      requestingFilesIn(full, found)
      continue
    }
    if (!/\.tsx?$/u.test(name)) continue
    if (requestPattern.test(readFileSync(full, 'utf8'))) found.push(slashPath(full))
  }
}

function requestingFiles(): string[] {
  const found: string[] = []
  requestingFilesIn('src', found)
  requestingFilesIn('electron', found)
  return found.filter((file) => !/\.test\.|\.generated\.|\/tests\//u.test(file))
}

describe('every network service subscribes to the reachability owner or is exempt', () => {
  it('lists each subscriber as one that imports the owner', () => {
    for (const file of subscribers) expect(viaOwner(file), file).toBe(true)
  })

  it('places every file that makes an HTTP request in the subscriber or the exempt list', () => {
    const known = new Set([...subscribers, ...Object.keys(exempt)])
    expect(requestingFiles().filter((file) => !known.has(file))).toEqual([])
  })

  it('keeps the exempt list free of files that already subscribe or no longer exist', () => {
    for (const file of Object.keys(exempt)) {
      expect(() => readFileSync(file, 'utf8'), file).not.toThrow()
      expect(viaOwner(file), `${file} subscribes: move it to the subscribers`).toBe(false)
    }
  })
})
