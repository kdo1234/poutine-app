import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Android manifest keeps the vault out of Auto Backup (DS2-15)', () => {
  it('sets allowBackup to false and leaves cleartext traffic on', () => {
    const manifest = readFileSync(join(process.cwd(), 'android/app/src/main/AndroidManifest.xml'), 'utf8')
    const application = manifest.match(/<application\b([^>]*)>/)
    expect(application).not.toBeNull()
    const attrs = application[1]
    expect(attrs).toMatch(/\bandroid:allowBackup="false"/)
    expect(attrs).not.toMatch(/\bandroid:allowBackup="true"/)
    expect(attrs).toMatch(/\bandroid:usesCleartextTraffic="true"/)
  })
})
