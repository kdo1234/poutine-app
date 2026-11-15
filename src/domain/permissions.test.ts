// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { permissionDeniedNotice } from './appNotices'
import { permissionWords } from './permissionWords.generated'
import { permissionDeniedError, permissionDeniedMessage, permissionKindFromCode, permissionKindFromError, permissionKinds } from './permissions'

describe('permission words and codes (Z13)', () => {
  it.each(permissionKinds)('%s says it is off and where to turn it on, on iOS and on a Mac', (kind) => {
    const denied = permissionDeniedError(kind, 'ios')
    expect(denied.message).toMatch(/^.+ access is off for Poutine\. Turn on .+ for Poutine in Settings to .+\.$/)
    expect(denied.code).toBe(`permission-${kind}`)
    expect(permissionKindFromError(denied)).toBe(kind)
    expect(permissionDeniedMessage(kind, 'mac')).toMatch(/ in System Settings › .+\.$/)
  })

  it('words exactly the kinds there are (shared/permission-words.json is what Swift reads too)', () => {
    expect(Object.keys(permissionWords.kinds)).toEqual([...permissionKinds])
  })

  it('keeps the words the iOS speech plugin rejects with (SpeechPermissionMessages)', () => {
    expect(permissionDeniedMessage('microphone', 'ios')).toBe('Microphone access is off for Poutine. Turn on Microphone for Poutine in Settings to record.')
    expect(permissionDeniedMessage('speech', 'ios')).toBe('Speech Recognition access is off for Poutine. Turn on Speech Recognition for Poutine in Settings to transcribe.')
  })

  it('reads a denial only from a permission code (native rejections and the request owners)', () => {
    expect(permissionKindFromError({ code: 'permission-local-network' })).toBe('local-network')
    expect(permissionKindFromCode('permission-teleport')).toBeNull()
    expect(permissionKindFromCode(undefined)).toBeNull()
    expect(permissionKindFromError(new Error('Speech recognizer is not available'))).toBeNull()
    expect(permissionKindFromError('nope')).toBeNull()
  })

  it('shows a denial as one notice per kind, with Open Settings', () => {
    expect(permissionDeniedNotice('camera', 'ios')).toEqual({
      key: 'permission:camera',
      noticeClass: 'permission',
      title: 'Camera access is off',
      message: 'Camera access is off for Poutine. Turn on Camera for Poutine in Settings to scan a pairing code.',
      action: { kind: 'open-permission-settings', permission: 'camera', label: 'Open Settings' },
    })
  })
})
