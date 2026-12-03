import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildNumberFromCount,
  commitBuiltAtFromIso,
  literalVersionHits,
  marketingVersion,
  stampInfoPlist,
  versionXcconfigText,
  writeVersionXcconfig,
} from './versionSource.mjs'

describe('version source', () => {
  it('takes the marketing version from package.json and the build number from the commit count', () => {
    expect(marketingVersion({ version: '0.1.0' })).toBe('0.1.0')
    expect(() => marketingVersion({ version: '1.0' })).toThrow(/only marketing version/)
    expect(buildNumberFromCount('0042\n')).toBe('42')
    expect(() => buildNumberFromCount('HEAD')).toThrow(/commit count/)
    const writes = []
    const text = writeVersionXcconfig('/repo', {
      pkg: { version: '0.1.0' },
      runGit: () => '42\n',
      write: (path, body) => writes.push([path, body]),
    })
    expect(text).toBe(versionXcconfigText({ version: '0.1.0', buildNumber: '42' }))
    expect(writes).toEqual([[join('/repo', 'ios/App/Version.xcconfig'), text]])
  })

  it('stamps a plist copy and keeps $(MARKETING_VERSION) out of the literal count', () => {
    const stamped = stampInfoPlist('<string>$(MARKETING_VERSION)</string>\n<string>$(CURRENT_PROJECT_VERSION)</string>\n', '0.1.0', '42')
    expect(stamped).toBe('<string>0.1.0</string>\n<string>42</string>\n')
    expect(literalVersionHits('MARKETING_VERSION = 1.0\nCURRENT_PROJECT_VERSION = 1\n')).toBe(2)
    expect(literalVersionHits('<key>CFBundleShortVersionString</key>\n<string>$(MARKETING_VERSION)</string>\n')).toBe(0)
    expect(literalVersionHits('<key>CFBundleInfoDictionaryVersion</key>\n<string>6.0</string>\n<plist version="1.0">\n')).toBe(0)
    expect(literalVersionHits('<key>CFBundleVersion</key>\n<string>1</string>\n')).toBe(1)
  })

  it('turns the commit time into UTC with milliseconds and does not read the clock', () => {
    expect(commitBuiltAtFromIso('2026-11-06T12:00:00-04:00')).toBe('2026-11-06T16:00:00.000Z')
    expect(() => commitBuiltAtFromIso('not-a-time')).toThrow(/not a timestamp/)
  })
})
