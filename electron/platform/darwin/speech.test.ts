import { expect, it } from 'vitest'
import { macSpeech, macSpeechExecutable } from './speech'

it('uses the dev override before the packaged helper', () => {
  expect(macSpeech.available).toBe(true)
  expect(macSpeechExecutable({
    devOverride: '/opt/PoutineSpeechHelper',
    isPackaged: false,
    cwd: '/repo',
    resourcesPath: '/res',
    exists: () => false,
  })).toBe('/opt/PoutineSpeechHelper')
})
