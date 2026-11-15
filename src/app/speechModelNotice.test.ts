import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { speechModelDownloadNotice } from '../domain/appNotices'
import { speechSystemDownloadMessage } from '../domain/speechModelDownload'
import { clearEngineRegistryForTests, registerSpeechEngine } from '../services/engines/engineRegistry'
import type { SpeechEngine } from '../services/engines/engineTypes'
import { publishAppNotice, resetAppNoticesForTest, runAppNoticeAction, useAppNotices } from './appNoticeStore'

afterEach(() => {
  resetAppNoticesForTest()
  clearEngineRegistryForTests()
})

describe('speech model download notice', () => {
  it('leads with the missing model and Allow download consents', async () => {
    const message = speechSystemDownloadMessage('phone', true)
    const prepare = vi.fn(async () => undefined)
    registerSpeechEngine({
      id: 'apple-speechanalyzer',
      label: 'Apple SpeechAnalyzer',
      local: true,
      availability: async () => ({ state: 'needsDownload', managedBySystem: true }),
      prepare,
    } as unknown as SpeechEngine)
    publishAppNotice(speechModelDownloadNotice(message))
    const { result } = renderHook(() => useAppNotices())
    const notice = result.current.find((item) => item.key === 'speech-model-download')
    expect(notice?.title).toBe('Speech model not installed')
    expect(notice?.message).toBe(message)
    expect(notice?.message).not.toContain('On-device models')
    expect(notice?.ref).toMatch(/\S/)
    expect(notice?.action).toEqual({ kind: 'allow-speech-model-download', label: 'Allow download' })
    await act(async () => {
      runAppNoticeAction(notice!.action!)
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ consentToSystemDownload: true })))
    })
  })
})
