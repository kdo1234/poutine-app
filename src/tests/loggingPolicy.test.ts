// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeRepoPath, repoRoot, sourceFiles } from './sourceFileScanner'

const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.swift'])
const consoleCallPattern = /\bconsole\.(?:log|warn|error|info|debug)\b/u
const nativeLogCallPattern = /\b(?:NSLog|print)\s*\(|\bFileHandle\.standardError\b/u
const appendFileCallPattern = /\bappendFile(?:Sync)?\s*\(/gu
// Electron runtime does not call appendFile. Log bytes go through electron/atomicWrite.ts
// (appendBytesSync) after redaction in persistedLog.ts. A hit is a raw log write (SEC-7).
// Each former caller names how its file stayed bounded (V6); that note now lives on the owner.
const appendFileAllowlist = new Map<string, { count: number; reason: string; retention: string }>([])
// Swift runtime files that open a file for appending, and how often: only the redacting
// native log file writer persists logs (SEC-7); the others write data (audio, transcripts,
// archives, vault files, the capture outbox), never a diagnostic line.
const swiftFileWriterPattern = /\bFileHandle\(\s*for(?:WritingTo|Updating):/gu
const swiftFileWriterAllowlist = new Map<string, { count: number; reason: string }>([
  ['swift/PoutineSyncCore/Sources/PoutineLogging/PoutineNativeLogFile.swift', { count: 1, reason: 'the redacting JSON-lines native log writer itself' }],
  ['ios/PoutineMobileCore/Sources/PoutineMobileCore/VaultWriteQueue.swift', { count: 1, reason: 'a queue append job writes vault content' }],
  ['ios/PoutineMobileCore/Sources/PoutineMobileCore/GitRepoArchiveStore.swift', { count: 1, reason: 'the streamed backup archive (SY11), not a log' }],
  ['ios/PoutineMobileCore/Sources/PoutineMobileCore/BackupGcm.swift', { count: 1, reason: 'an encrypted backup archive or its decrypted tar.gz (SY9), not a log' }],
  ['swift/PoutineGitCore/Sources/PoutineGitCore/GitBackupTar.swift', { count: 1, reason: 'a file unpacked from a backup archive, not a log' }],
  ['ios/PoutineMobileCore/Sources/PoutineCapture/CaptureAudioSpool.swift', { count: 2, reason: 'recorded audio' }],
  ['ios/PoutineSpeechCore/Sources/PoutineSpeechCore/SpeechTranscriptJournal.swift', { count: 1, reason: 'the transcript journal (user content kept for recovery), not a diagnostic log' }],
  ['ios/PoutineWatchCore/Sources/PoutineWatchCore/CAFRecovery.swift', { count: 1, reason: 'a recorded audio file repaired in place' }],
  ['swift/PoutineFileProtection/Sources/PoutineFileProtection/VaultFileAccess.swift', { count: 1, reason: 'fsync of a vault file the protection owner just wrote, not a diagnostic log' }],
])
// A diagnostics file (`.poutine/diagnostics/…`) is a log: only the native log writer writes one.
const swiftDiagnosticsFilePattern = /appendingPathComponent\(\s*"(?:\.poutine\/)?diagnostics/u
const runtimeConsoleAllowlist = new Set([
  // Test infrastructure, not runtime logging: every model-based property prints its
  // seed so a failure is reproducible (like the Swift convergence fuzzer below).
  'src/test/propertyTesting.ts',
  // Same for the seeded chaos / fault-injection cases: each prints the seeds it runs.
  'src/test/chaosTesting.ts',
  // And for the skip policy (Y11): a skipped test prints why, so no skip is silent.
  'src/test/skipPolicy.ts',
  // The ratchet helper's warning and note (a size rise, a pin that fell), not a renderer log.
  'src/test/ratchetRecord.ts',
])
const nativeLogAllowlist = new Set([
  'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineNativeLogger.swift',
  'ios/PoutineMobileCore/Sources/PoutineMobileCore/PoutineNativeLogger.swift',
  'mac/BluetoothSyncHelper/Sources/PoutineLanSyncHelper/main.swift',
  // Protocol stderr read by Electron main (which logs it through redaction): the speech
  // helper reports only an error's type, domain and code; the sandbox helper its refusal.
  'mac/BluetoothSyncHelper/Sources/PoutineSpeechHelper/main.swift',
  'mac/SandboxHelper/Sources/PoutineSandboxHelper/main.swift',
  // The events-only test clock's stall trace goes to the test log (stderr), never to a shipped log.
  'swift/PoutineSyncCore/Sources/PoutineSyncCore/LanWaitClock.swift',
  // Test executable usage line.
  'ios/PoutineMobileCore/Tests/PoutineCaptureChaosWorker/main.swift',
  // Test diagnostics, not runtime logging: the convergence fuzzer prints its seed and
  // kept-repo path so a failure is reproducible; the loopback server's print() is inside
  // the embedded Python HTTP server source.
  'swift/PoutineGitCore/Tests/PoutineGitCoreTests/ConvergenceFuzzTests.swift',
  'swift/PoutineGitCore/Tests/PoutineGitCoreTests/LoopbackGitHttpServer.swift',
  // L1 sync-latency budgets print the measured edit → other-device latency.
  'mac/BluetoothSyncHelper/Tests/PoutineBluetoothSyncHelperTests/HelperProcessE2ETests.swift',
  // P1 freeform-ink perf test prints the measured 2k-stroke latency and sidecar size.
  'ios/PoutineMobileCore/Tests/PoutineMobileCoreTests/DigitalPaperFreeformPerfTests.swift',
  // READ-6 device index service test prints the measured WAL bound (a reported measurement).
  'swift/PoutineIndexCore/Tests/PoutineIndexEngineTests/DeviceIndexServiceTests.swift',
  // READ-6 performance targets print the measured rebuild and list-page times.
  'swift/PoutineIndexCore/Tests/PoutineIndexEngineTests/DeviceIndexPerformanceTests.swift',
  // DS4-12 live Hub download prints the cancel state, the Download label, and the install marker.
  'ios/PoutineMobileCore/Tests/PoutineMobileCoreTests/LiveMLXDownloadTests.swift',
])

function isTestFile(file: string) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file)
}

function policySourceFiles(root: string) {
  return sourceFiles(root, { sourceExtensions })
}

describe('logging policy', () => {
  it('only imports electron-log through the Poutine Electron logger wrapper', async () => {
    const files = (await Promise.all(['electron', 'src'].map(policySourceFiles))).flat()
      .filter((file) => !file.endsWith(join('electron', 'logger.ts')))
      .filter((file) => !file.endsWith(join('src', 'tests', 'loggingPolicy.test.ts')))
    const matches: string[] = []
    for (const file of files) {
      if ((await readFile(file, 'utf8')).includes('electron-log')) {
        matches.push(normalizeRepoPath(file))
      }
    }

    expect(matches).toEqual([])
  })

  it('does not use raw console logging in Electron runtime files', async () => {
    const files = (await policySourceFiles('electron')).filter((file) => !isTestFile(file))
    const matches: string[] = []
    for (const file of files) {
      if (consoleCallPattern.test(await readFile(file, 'utf8'))) {
        matches.push(normalizeRepoPath(file))
      }
    }

    expect(matches).toEqual([])
  })

  it('does not use raw console logging in renderer runtime files', async () => {
    const files = (await policySourceFiles('src')).filter((file) => !isTestFile(file))
    const matches: string[] = []
    for (const file of files) {
      const normalized = normalizeRepoPath(file)
      if (runtimeConsoleAllowlist.has(normalized)) continue
      if (consoleCallPattern.test(await readFile(file, 'utf8'))) {
        matches.push(normalized)
      }
    }

    expect(matches).toEqual([])
  })

  it('does not use raw native logging outside logger wrappers and protocol stdout helpers', async () => {
    const files = (await Promise.all(['ios', 'swift', 'mac/BluetoothSyncHelper'].map(policySourceFiles))).flat()
    const matches: string[] = []
    for (const file of files) {
      const normalized = normalizeRepoPath(file)
      if (nativeLogAllowlist.has(normalized)) continue
      if (nativeLogCallPattern.test(await readFile(file, 'utf8'))) {
        matches.push(normalized)
      }
    }

    expect(matches).toEqual([])
  })

  it('persists Electron logs only through the redacting log writer, never a raw appendFile (SEC-7)', async () => {
    const files = (await policySourceFiles('electron')).filter((file) => !isTestFile(file))
    const unexpected: string[] = []
    for (const file of files) {
      const normalized = normalizeRepoPath(file)
      // Test children and fixtures (chaos runs, fake servers) are not shipped runtime code.
      if (normalized.startsWith('electron/chaos/') || normalized.startsWith('electron/testFixtures/')) continue
      const count = (await readFile(file, 'utf8')).match(appendFileCallPattern)?.length ?? 0
      if (count !== (appendFileAllowlist.get(normalized)?.count ?? 0)) unexpected.push(`${normalized}: ${count}`)
    }

    expect(unexpected).toEqual([])
    expect([...appendFileAllowlist].filter(([, entry]) => entry.retention.trim() === '').map(([file]) => file)).toEqual([])
    expect(await readFile(join(repoRoot, 'electron/persistedLog.ts'), 'utf8')).toContain('redactLogDetails')
  })

  it('persists native logs only through the redacting native log writer, never a raw FileHandle (SEC-7)', async () => {
    const files = (await Promise.all(['ios', 'swift', 'mac'].map(policySourceFiles))).flat()
      .map(normalizeRepoPath)
      .filter((file) => file.endsWith('.swift') && !/\/Tests\//u.test(file) && !file.endsWith('.generated.swift'))
    const unexpected: string[] = []
    const diagnosticsWriters: string[] = []
    for (const file of files) {
      const text = await readFile(join(repoRoot, file), 'utf8')
      const count = text.match(swiftFileWriterPattern)?.length ?? 0
      if (count !== (swiftFileWriterAllowlist.get(file)?.count ?? 0)) unexpected.push(`${file}: ${count}`)
      if (swiftDiagnosticsFilePattern.test(text) && file !== 'swift/PoutineSyncCore/Sources/PoutineLogging/PoutineNativeLogFile.swift') diagnosticsWriters.push(file)
    }
    expect(unexpected).toEqual([])
    expect(diagnosticsWriters).toEqual([])
    expect(await readFile(join(repoRoot, 'swift/PoutineSyncCore/Sources/PoutineLogging/PoutineNativeLogFile.swift'), 'utf8')).toContain('PoutineNativeLogFormatter.sanitizedFields')
  })

  it('keeps Electron and renderer logger adapters behind shared redaction', async () => {
    const adapters = [
      'electron/logger.ts',
      'src/services/logger.ts',
    ]

    for (const adapter of adapters) {
      const content = await readFile(join(repoRoot, adapter), 'utf8')
      expect(content).toContain('redactLogDetails')
    }
    expect(await readFile(join(repoRoot, 'src/services/poutineLoggerAdapter.ts'), 'utf8')).toContain('redactError')
  })
})
