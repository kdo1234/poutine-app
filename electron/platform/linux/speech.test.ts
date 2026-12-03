import { expect, it } from 'vitest'
import { linuxSpeech, linuxSpeechEngine } from './speech'

it('does not start the Apple speech helper and reports whisper.cpp missing', () => {
  expect(linuxSpeech).toEqual({ available: false, executable: null })
  expect(linuxSpeechEngine(() => false)).toEqual({ id: 'whisper-cpp', available: false, executable: null })
})
