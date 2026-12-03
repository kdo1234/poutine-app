import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { speechAvailabilityReasonCodes } from '../platform/nativeContracts.generated'
import {
  parseSpeechAvailabilityReasonCode,
  SpeechAvailabilityReasonError,
  speechAvailabilityReasonCopy,
  speechAvailabilityReasonIsModel,
  speechDownloadSurfaceFor,
  speechSystemDownloadMessage,
} from './speechModelDownload'
import { swiftWithoutComments } from '../tests/swiftSourceText'

describe('speechSystemDownloadMessage', () => {
  it('tells an iPhone the model is missing, the recording is kept, and to tap Allow download', () => {
    const message = speechSystemDownloadMessage('phone', true)
    expect(message).toBe("Apple's speech model is not on this iPhone yet. The recording is still on this iPhone. Tap Allow download.")
    expect(message).not.toContain('On-device models')
    expect(message).not.toMatch(/^Error/)
  })

  it('names Settings → On-device models only on the Mac', () => {
    const mac = speechSystemDownloadMessage('mac', false)
    expect(mac).toContain('Settings → On-device models')
    expect(speechSystemDownloadMessage('pad', true)).not.toContain('On-device models')
    expect(speechSystemDownloadMessage('pad', true)).toContain('this iPad')
  })

  it('matches the Swift source of the words', () => {
    const swift = swiftWithoutComments(readFileSync('ios/PoutineSpeechCore/Sources/PoutineSpeechCore/SpeechAnalyzerCore.swift', 'utf8'))
    for (const surface of ['mac', 'phone', 'pad'] as const) {
      for (const kept of [false, true]) {
        expect(swift).toContain(speechSystemDownloadMessage(surface, kept))
      }
    }
  })

  it('maps the host class onto the surface', () => {
    expect(speechDownloadSurfaceFor('iphone')).toBe('phone')
    expect(speechDownloadSurfaceFor('ipad')).toBe('pad')
    expect(speechDownloadSurfaceFor('mac')).toBe('mac')
    expect(speechDownloadSurfaceFor('windows')).toBe('mac')
    expect(speechDownloadSurfaceFor('linux')).toBe('mac')
  })
})

describe('speech availability reason codes', () => {
  it('has copy for every code in the native contract, on every surface', () => {
    for (const code of speechAvailabilityReasonCodes) {
      for (const surface of ['mac', 'phone', 'pad'] as const) expect(speechAvailabilityReasonCopy(code, surface).length).toBeGreaterThan(10)
    }
    expect(speechAvailabilityReasonCodes.filter(speechAvailabilityReasonIsModel)).toEqual(['assets-needed', 'assets-downloading'])
    expect(speechAvailabilityReasonCopy('assets-needed', 'phone')).toBe(speechSystemDownloadMessage('phone', false))
  })

  it('parses a listed code and throws a typed error for an unlisted one, a sentence or nothing', () => {
    for (const code of speechAvailabilityReasonCodes) expect(parseSpeechAvailabilityReasonCode(code)).toBe(code)
    for (const value of ['Unsupported locale.', 'unavailable', '', undefined, 4]) {
      expect(() => parseSpeechAvailabilityReasonCode(value)).toThrow(SpeechAvailabilityReasonError)
      expect(() => parseSpeechAvailabilityReasonCode(value)).toThrow(expect.objectContaining({ code: 'unknown-speech-reason' }))
    }
  })
})
