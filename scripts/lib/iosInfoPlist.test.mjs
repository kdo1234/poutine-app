import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { vaultFileSharingKeys, withoutVaultFileSharing } from './iosInfoPlist.mjs'

const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${body}</dict>\n</plist>\n`

describe('iOS Info.plist: the vault is not shared for editing outside Poutine (STORE-9)', () => {
  it('turns both file-sharing keys off', () => {
    const patched = withoutVaultFileSharing(plist('\t<key>UIFileSharingEnabled</key>\n\t<true/>\n\t<key>LSSupportsOpeningDocumentsInPlace</key>\n\t<true/>\n'))
    expect(patched).toContain('<key>UIFileSharingEnabled</key>\n\t<false/>')
    expect(patched).toContain('<key>LSSupportsOpeningDocumentsInPlace</key>\n\t<false/>')
    expect(patched).not.toContain('<true/>')
  })

  it('adds a missing key as false and is idempotent', () => {
    const once = withoutVaultFileSharing(plist(''))
    for (const key of vaultFileSharingKeys) expect(once).toContain(`<key>${key}</key>\n\t<false/>`)
    expect(withoutVaultFileSharing(once)).toBe(once)
  })

  it('holds for the checked-in app plist', () => {
    const appPlist = readFileSync(join(process.cwd(), 'ios/App/App/App/Info.plist'), 'utf8')
    expect(withoutVaultFileSharing(appPlist)).toBe(appPlist)
  })
})
