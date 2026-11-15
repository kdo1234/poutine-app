import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { deviceClassCapabilityRuleEntries, platformCapabilityRuleEntries, platformSniffAllowlist } from './platformCapabilityChecks.mjs'
import { existsSync } from 'node:fs'

// Slice F4 (PHASES-1-9-PLAN.md): device-class/native-platform checks must go
// through the capability module (src/app/deviceClass.ts,
// src/app/platformPolicy.ts) rather than bare literal comparisons or raw
// Capacitor calls scattered through feature code. These selectors are wired
// into eslint.config.js; this test exercises the selector logic directly
// against small in-memory fixtures so it does not depend on which real files
// have or haven't been migrated yet.

const linter = new Linter()

function lint(code, entries = deviceClassCapabilityRuleEntries) {
  return linter.verify(code, {
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    rules: {
      'no-restricted-syntax': ['error', ...entries],
    },
  })
}

describe('platform capability check selectors (F4)', () => {
  it('flags a bare deviceClass === literal comparison', () => {
    const messages = lint("function f(deviceClass) { if (deviceClass === 'mac') return 1 }")
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toMatch(/deviceClass/)
  })

  it('flags a bare deviceClass !== literal comparison, literal-first', () => {
    const messages = lint("function f(deviceClass) { if ('iphone' !== deviceClass) return 1 }")
    expect(messages).toHaveLength(1)
  })

  it('flags a property-access deviceClass comparison (e.g. props.deviceClass)', () => {
    const messages = lint("function f(props) { if (props.deviceClass === 'ipad') return 1 }")
    expect(messages).toHaveLength(1)
  })

  it('flags a raw Capacitor.isNativePlatform() member access', () => {
    const messages = lint("function f(cap) { return cap?.isNativePlatform?.() }")
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toMatch(/isNativePlatform/)
  })

  it('flags a raw __PLATFORM__ read', () => {
    const messages = lint("function f() { return typeof __PLATFORM__ !== 'undefined' && __PLATFORM__ === 'mobile' }")
    expect(messages).toHaveLength(2)
    expect(messages[0].message).toMatch(/isMobileBuild/)
  })

  it('does not flag calling the sanctioned helper functions', () => {
    const messages = lint(
      "import { isMacDeviceClass, isPhoneDeviceClass } from 'x'\n" +
      "function f(deviceClass) { return isMacDeviceClass(deviceClass) || isPhoneDeviceClass(deviceClass) }",
    )
    expect(messages).toHaveLength(0)
  })

  it('does not flag an unrelated variable named "kind" compared to the same literal', () => {
    const messages = lint("function f(kind) { if (kind === 'mac') return 1 }")
    expect(messages).toHaveLength(0)
  })

  it('does not flag deviceClass compared to an unrelated literal', () => {
    const messages = lint("function f(deviceClass) { if (deviceClass === 'android') return 1 }")
    expect(messages).toHaveLength(0)
  })

  it('does not flag calling isNativePlatformAvailable()', () => {
    const messages = lint(
      "import { isNativePlatformAvailable } from 'x'\n" +
      "function f() { return isNativePlatformAvailable() }",
    )
    expect(messages).toHaveLength(0)
  })

  it('flags raw navigator and process platform sniffing (APP-3)', () => {
    for (const code of [
      "const mac = navigator.platform === 'MacIntel'",
      "const phone = navigator.userAgent.includes('iPhone')",
      'const brands = navigator.userAgentData?.brands',
      "const ios = /iPad/.test(window.navigator.userAgent)",
      "const darwin = process.platform === 'darwin'",
    ]) {
      const messages = lint(code, platformCapabilityRuleEntries)
      expect(messages, code).toHaveLength(1)
      expect(messages[0].message).toMatch(/APP-3.*platform sniffing/)
    }
    expect(lint("const online = navigator.onLine && process.env.NODE_ENV", platformCapabilityRuleEntries)).toHaveLength(0)
  })

  it('keeps every platform-sniff exemption a real file with a reason', () => {
    for (const [file, reason] of Object.entries(platformSniffAllowlist)) {
      expect(existsSync(file), file).toBe(true)
      expect(reason.length, file).toBeGreaterThan(20)
    }
  })
})
