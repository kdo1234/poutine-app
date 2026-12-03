import { describe, expect, it } from 'vitest'
import { assertBrowsers, browsersForPlatform, installCommand, missingBrowsers } from './playwrightBrowsers.mjs'

const fake = (present) => Object.fromEntries(['chromium', 'webkit'].map((n) => [n, { executablePath: () => (present.includes(n) ? process.execPath : '/nonexistent/' + n) }]))

describe('playwrightBrowsers', () => {
  it.each([['darwin', ['chromium', 'webkit']], ['linux', ['chromium']], ['win32', ['chromium']]])('%s uses %j', (platform, expected) => {
    expect(browsersForPlatform(platform)).toEqual(expected)
  })

  it('follows the mobile suite of the platform table', () => {
    const suites = [{ id: 'mobile', linux: 'run', darwin: { excluded: 'x' } }]
    expect(browsersForPlatform('linux', suites)).toEqual(['chromium', 'webkit'])
    expect(browsersForPlatform('darwin', suites)).toEqual(['chromium'])
  })

  it('names the missing browsers and the install command', () => {
    expect(missingBrowsers(['chromium', 'webkit'], fake(['chromium']))).toEqual(['webkit'])
    expect(() => assertBrowsers(['chromium', 'webkit'], fake(['chromium']))).toThrow('run npx playwright install chromium webkit')
    expect(() => assertBrowsers(['chromium'], fake(['chromium']))).not.toThrow()
    expect(installCommand(['chromium'])).toBe('npx playwright install chromium')
  })
})
