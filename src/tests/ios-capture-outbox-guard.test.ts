// @vitest-environment node
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// STORE-9: on iOS the app's vault write queue is the only vault writer. The capture surfaces
// that run outside the app process (Share and Safari extensions, the widget extension that
// also compiles the capture intents, the Watch app) build only against the dependency-free
// capture outbox (PoutineCapture / PoutineWatchCore), so they can't reach a vault: they write
// the App Group outbox, which the app drains through the queue (VaultWriteQueueTests covers
// the drain). Their targets build only on a device or simulator, so this guards their source.
const outOfProcessTargets = ['ios/ShareExtension', 'ios/SafariExtension', 'ios/PoutineWidgets', 'ios/CaptureIntents', 'ios/WatchQuickCapture']
const allowedPoutineModules = new Set(['PoutineCapture', 'PoutineWatchCore', 'PoutineListeningCore'])

async function swiftFiles(dir: string): Promise<string[]> {
  const entries = await readdir(join(repoRoot, dir), { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return entry.name === 'UITests' ? [] : swiftFiles(path)
    return entry.name.endsWith('.swift') ? [path] : []
  }))
  return nested.flat()
}

describe('out-of-process capture surfaces never write the vault (STORE-9)', () => {
  it('import only the capture outbox modules, never the vault, sync or git cores', async () => {
    const files = (await Promise.all(outOfProcessTargets.map(swiftFiles))).flat()
    expect(files.length).toBeGreaterThanOrEqual(outOfProcessTargets.length)
    for (const file of files) {
      const source = await readFile(join(repoRoot, file), 'utf8')
      const poutineImports = [...source.matchAll(/^(?:@\w+\s+)*import\s+(Poutine\w*)/gmu)].map((match) => match[1])
      for (const module of poutineImports) expect(allowedPoutineModules, `${file} imports ${module}`).toContain(module)
      // Nothing that writes a vault folder directly: the plain test writer, the processor
      // (the app runs it), the queue, or the app's Documents folder where vaults live.
      expect(source, file).not.toMatch(/\b(?:CaptureDirectoryVaultWriter|CaptureProcessor|VaultWriteQueue)\b|\.documentDirectory\b/u)
    }
  })

  it('hand captures to the app through the outbox and its Darwin notification', async () => {
    const [share, safari] = await Promise.all([
      readFile(join(repoRoot, 'ios/ShareExtension/ShareViewController.swift'), 'utf8'),
      readFile(join(repoRoot, 'ios/SafariExtension/SafariWebExtensionHandler.swift'), 'utf8'),
    ])
    for (const source of [share, safari]) {
      expect(source).toMatch(/CaptureOutbox(?: = )?\.shared\(appGroupId: QuickCaptureRules\.appGroupId\)/u)
      expect(source).toMatch(/try outbox\.add\(/u)
      expect(source).toContain('CaptureSignals.postOutboxChanged()')
    }
  })
})
