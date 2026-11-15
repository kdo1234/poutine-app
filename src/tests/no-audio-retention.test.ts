// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// Rule (E2): never keep audio for any transcript,
// anywhere in the app. Audio lives only in memory / temp until its transcript
// is saved, is never written to a vault and never crosses into JS to be
// stored. Behavioural per-path tests: iOS + iPad (PoutineSpeechCore
// RecordedAudioRetentionTests, PoutineSpeechAnalyzerTests), desktop helper
// (tests/electron/speech-helper.e2e.ts, SpeechHelperProcessTests), desktop
// optional engines (electron/audioTranscription.test.ts), Watch → iPhone
// (PoutineWatchCore WatchCaptureTransferTests: the Watch deletes its copy on
// the iPhone's receipt; PoutineWatchHandoffTests: record → transfer →
// transcribe leaves no audio anywhere). These guards keep new code from
// reopening a path.

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

describe('no audio kept for transcripts', () => {
  it('the iOS speech plugin never hands audio bytes to JS', async () => {
    const contract = JSON.parse(await read('shared/contracts/native/plugins/PoutineSpeech.json')) as { types: Record<string, unknown>; methods: Record<string, unknown> }
    expect(JSON.stringify(contract)).not.toMatch(/dataBase64/u)
    expect(Object.keys(contract.methods)).not.toEqual(expect.arrayContaining(['startChunkRecording']))
    const plugin = await read('ios/PoutinePlugins/Sources/PoutinePlugins/PoutineSpeechPlugin.swift')
    expect(plugin).not.toMatch(/base64EncodedString/u)
  })

  it('every iOS recorded file goes through the retention rule', async () => {
    const plugin = await read('ios/PoutinePlugins/Sources/PoutinePlugins/PoutineSpeechPlugin.swift')
    expect(plugin).toMatch(/RecordedAudioRetention\.finish\(/u)
    expect(plugin).toMatch(/RecordedAudioRetention\.sweep\(\)/u)
    // Recordings only ever go to the temporary directory.
    for (const match of plugin.matchAll(/AVAudioRecorder\(url: (\w+)/gu)) {
      expect(plugin).toMatch(new RegExp(`let ${match[1]} = FileManager\\.default\\.temporaryDirectory`, 'u'))
    }
  })

  it.each([
    'src/app/useTranscription.tsx',
    'src/app/liveTranscriptController.ts',
    'src/platform/desktopSpeech.ts',
    'src/platform/pcmCapture.ts',
    'src/services/engines/speechEngines.ts',
    'electron/speechHelperHost.ts',
    'electron/speechHelperIpc.ts',
  ])('%s never writes audio to the vault or disk', async (path) => {
    const source = await read(path)
    expect(source).not.toMatch(/writeBinaryFile|writeFile\(|saveAttachment|createWriteStream|from 'node:fs'/u)
  })

  it('the Watch records only into its capture outbox and the iPhone hands it to the capture outbox', async () => {
    const controller = await read('ios/WatchQuickCapture/WatchCaptureController.swift')
    expect(controller).toMatch(/recorder\.start\(writingTo: started\.audioURL\)/u)
    const recorder = await read('ios/WatchQuickCapture/WatchAudioRecorder.swift')
    expect(recorder).not.toMatch(/FileManager|documentDirectory|temporaryDirectory/u)
    const outbox = await read('ios/PoutineWatchCore/Sources/PoutineWatchCore/WatchCaptureOutbox.swift')
    expect(outbox).toMatch(/case \.received:[\s\S]*?deleteAudio\(of: &item\)/u)
    const handoff = await read('ios/PoutineMobileCore/Sources/PoutineWatchHandoff/WatchCaptureHandoff.swift')
    expect(handoff).toMatch(/outbox\.startRecording\(/u)
    expect(handoff).not.toMatch(/vaultRoot|writeFileAtomically|copyItem|moveItem/u)
  })
})
