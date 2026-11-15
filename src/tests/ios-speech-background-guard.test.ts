// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// E2 rule: iOS keeps recording/transcribing in the background. The
// native audio-session wiring can't run in a unit test (the decisions live in
// PoutineSpeechCore's BackgroundRecordingPolicy, covered by Swift tests), so
// guard the wiring at the source level; the simulator build proves it compiles.
const pluginPath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineSpeechPlugin.swift'
const plistPath = 'ios/App/App/App/Info.plist'

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

describe('iOS background recording wiring', () => {
  it('declares the audio UIBackgroundMode', async () => {
    const plist = await read(plistPath)
    const modes = /<key>UIBackgroundModes<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(plist)?.[1] ?? ''
    expect([...modes.matchAll(/<string>([^<]+)<\/string>/gu)].map((match) => match[1])).toContain('audio')
  })

  it('records with a playAndRecord session that accepts Bluetooth input and never mutes other audio', async () => {
    const plugin = await read(pluginPath)
    expect(plugin).not.toMatch(/setCategory\(\.record\b/u)
    expect(plugin).toMatch(/setCategory\(\.playAndRecord,[^)]*\.allowBluetoothHFP/u)
  })

  it('pauses/resumes on interruptions, restarts on route changes and applies the shared policy', async () => {
    const plugin = await read(pluginPath)
    expect(plugin).toMatch(/AVAudioSession\.interruptionNotification/u)
    expect(plugin).toMatch(/AVAudioSession\.routeChangeNotification/u)
    expect(plugin).toMatch(/AVAudioSession\.mediaServicesWereResetNotification/u)
    expect(plugin).toMatch(/BackgroundRecordingPolicy\(\)/u)
    expect(plugin).toMatch(/notifyListeners\("recordingState"/u)
  })

  it('does not stop a recording when the app backgrounds', async () => {
    const plugin = await read(pluginPath)
    expect(plugin).not.toMatch(/didEnterBackgroundNotification/u)
  })
})
