import { describe, expect, it } from 'vitest'
import { infoPlistsMissingManifest, manifestProblems, privacyManifestXml } from './privacyManifest.mjs'

describe('privacy manifests', () => {
  it('declares the required reasons, and the app-group reason only where the group is shared', () => {
    const shared = privacyManifestXml({ sharedAppGroup: true })
    const own = privacyManifestXml({ sharedAppGroup: false })
    expect(manifestProblems(shared, { sharedAppGroup: true })).toEqual([])
    expect(manifestProblems(own, { sharedAppGroup: false })).toEqual([])
    expect(shared).toContain('<string>1C8F.1</string>')
    expect(own).not.toContain('<string>1C8F.1</string>')
    expect(manifestProblems(own, { sharedAppGroup: true })).toContain('1C8F.1')
    expect(manifestProblems(shared, { sharedAppGroup: false })).toContain('unexpected 1C8F.1')
    const dropped = own.replace('<string>35F9.1</string>', '<string>GONE</string>')
    expect(manifestProblems(dropped, { sharedAppGroup: false })).toContain('35F9.1')
  })

  it('names an Info.plist whose sibling manifest is absent', () => {
    expect(infoPlistsMissingManifest(['ios/App/Info.plist', 'ios/App/Other.plist'], () => false)).toEqual(['ios/App/Info.plist'])
  })
})
