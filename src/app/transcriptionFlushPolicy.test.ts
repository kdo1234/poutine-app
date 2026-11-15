// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { shouldStopTranscriptionForFlushReason, transcriptionStopMessageForFlushReason } from './transcriptionFlushPolicy'

describe('shouldStopTranscriptionForFlushReason', () => {
  it.each(['vault-refresh', 'manual-reindex', 'reload-vault-from-disk'])('keeps recording active during %s', (reason) => {
    expect(shouldStopTranscriptionForFlushReason(reason)).toBe(false)
  })

  // Hiding, occluding or minimizing the window (or a transient iOS
  // resign-active such as Control Center) must only flush drafts: the
  // recording keeps running.
  it.each([
    'visibilitychange:hidden',
    'freeze',
    'suspend',
    'native:willResignActive',
    'native:sceneWillResignActive',
  ])('flushes without stopping recording for %s', (reason) => {
    expect(shouldStopTranscriptionForFlushReason(reason)).toBe(false)
  })

  // Rule (E2): iOS keeps recording and transcribing in the
  // background (audio UIBackgroundMode). Backgrounding or locking the screen
  // flushes drafts but never stops the recording; only an explicit Stop, an
  // unrecoverable interruption or low storage ends it (native side).
  it.each([
    'native:didEnterBackground',
    'native:sceneDidEnterBackground',
  ])('keeps recording when iOS backgrounds (%s)', (reason) => {
    expect(shouldStopTranscriptionForFlushReason(reason)).toBe(false)
  })

  it.each([
    'beforeunload',
    'pagehide',
    'native:checkpoint',
    'native:macos-suspend',
    'main-process-request',
    'vault-switch',
    'reset-view-state',
  ])('stops recording for %s', (reason) => {
    expect(shouldStopTranscriptionForFlushReason(reason)).toBe(true)
  })
})

describe('transcriptionStopMessageForFlushReason', () => {
  it.each(['native:didEnterBackground', 'native:sceneDidEnterBackground', 'vault-switch'])('uses the plain stop message for %s', (reason) => {
    expect(transcriptionStopMessageForFlushReason(reason)).toBe('Recording stopped.')
  })
})
