import { expect, it } from 'vitest'
import { windowsSpeech } from './speech'

it('does not construct the Apple speech helper', () => {
  expect(windowsSpeech).toEqual({ available: false, executable: null })
})
