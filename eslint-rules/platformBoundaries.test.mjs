import { describe, expect, it } from 'vitest'
import { Linter, RuleTester } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import {
  identifierWords,
  isPlatformName,
  noPlatformInferenceFromApiRule,
  noRawCapacitorRule,
  platformBoundaryAllowlists,
  platformBoundaryConfigs,
  platformBoundaryMessages,
} from './platformBoundaries.mjs'

// `poutine-platform/*` (APP-3): fixtures exercise each rule directly, independent
// of the real tree; eslint.config.js wires them over src/ via platformBoundaryConfigs.

RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
})

ruleTester.run('no-raw-capacitor', noRawCapacitorRule, {
  valid: [
    "import { registerPlugin } from '@capacitor/core'\nconst Plugin = registerPlugin('PoutineListeningPlayer')",
    "import { isNativePluginAvailable } from '../platform/nativePluginAvailability'\nconst ok = isNativePluginAvailable('PoutineSpeech')",
    "import { Keyboard } from '@capacitor/keyboard'",
  ],
  invalid: [
    // The pre-fix listeningPlayerNative probe.
    {
      code: "import { Capacitor, registerPlugin } from '@capacitor/core'\nconst ok = Capacitor.isPluginAvailable('PoutineListeningPlayer')",
      errors: [{ messageId: 'rawCapacitor' }, { messageId: 'rawCapacitor' }],
    },
    { code: "const cap = globalThis.Capacitor", errors: [{ messageId: 'rawCapacitor' }] },
    { code: "const platform = window['Capacitor']?.getPlatform()", errors: [{ messageId: 'rawCapacitor' }] },
    { code: "const { Capacitor } = await import('@capacitor/core')", errors: [{ messageId: 'rawCapacitor' }] },
  ],
})

ruleTester.run('no-platform-inference-from-api', noPlatformInferenceFromApiRule, {
  valid: [
    // Feature detection: the capability is the method itself.
    'void platformApi()?.lanSyncCommand?.(command)',
    'if (window.poutine?.reopenApp) await window.poutine.reopenApp()',
    "const canReveal = typeof host?.revealVault === 'function'",
    "const hasSpeech = Boolean(api.speechStart)",
    // Asking the capability model.
    'const desktopHelperOwnsLanSync = lanSyncHelperDrivesBackgroundSync()',
    'function isElectronBuild() { return desktopHostBridge() !== null }',
    // Platform-named but not a presence test.
    "const isMobile = !isMac",
    "const macOnly = deviceClass.length > 0",
  ],
  invalid: [
    // The pre-fix AppShellInner inference.
    {
      code: "const desktopHelperOwnsLanSync = typeof platformApi()?.lanSyncConfigure === 'function'",
      errors: [{ messageId: 'platformInference' }],
    },
    // The pre-fix useLockState inference.
    {
      code: "function isElectronBuild() {\n  return !isMobileBuild() && typeof window !== 'undefined' && typeof window.poutine === 'object' && window.poutine !== null\n}",
      errors: [{ messageId: 'platformInference' }],
    },
    { code: 'const isDesktop = Boolean(window.poutine?.lanSyncConfigure)', errors: [{ messageId: 'platformInference' }] },
    { code: 'const onIOS = !!api.nativeHaptics', errors: [{ messageId: 'platformInference' }] },
    { code: "const runningOnMac = 'revealVault' in host", errors: [{ messageId: 'platformInference' }] },
    { code: 'state.isMobileHost = api.capture != null', errors: [{ messageId: 'platformInference' }] },
    { code: "const policy = { isElectron: typeof window.poutine !== 'undefined' }", errors: [{ messageId: 'platformInference' }] },
    { code: 'const isIPad = () => Boolean(host.powerDim)', errors: [{ messageId: 'platformInference' }] },
  ],
})

describe('platform boundary rules (APP-3)', () => {
  it('splits camelCase and SCREAMING names into platform words', () => {
    expect(identifierWords('desktopHelperOwnsLanSync')).toEqual(['desktop', 'helper', 'owns', 'lan', 'sync'])
    expect(identifierWords('IS_IOS_HOST')).toEqual(['is', 'ios', 'host'])
    expect(identifierWords('isIOSHost')).toEqual(['is', 'ios', 'host'])
  })

  it('recognises platform names, joining split words like I + Pad, and ignores look-alikes', () => {
    for (const name of ['isIPad', 'onIPhone', 'isMacOSHost', 'desktopHelperOwnsLanSync', 'IS_ANDROID', 'nativePlatform']) {
      expect(isPlatformName(name), name).toBe(true)
    }
    for (const name of ['machineId', 'macroText', 'scenarios', 'canReveal', 'hasSpeech', 'iPadding']) {
      expect(isPlatformName(name), name).toBe(false)
    }
  })

  it('cites APP-3 in every message', () => {
    for (const message of Object.values(platformBoundaryMessages)) expect(message).toMatch(/^APP-3 /)
  })

  it('gives every allowlist entry a reason', () => {
    for (const allowlist of Object.values(platformBoundaryAllowlists)) {
      for (const reason of Object.values(allowlist)) expect(reason.length).toBeGreaterThan(10)
    }
  })

  it('exempts a file only from the rule whose allowlist names it', () => {
    const linter = new Linter({ configType: 'flat' })
    const lint = (code, filename) => linter.verify(code, [
      { files: ['**/*.{ts,tsx}'], languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module' } },
      ...platformBoundaryConfigs,
    ], filename).map((message) => message.ruleId)
    const code = "const cap = globalThis.Capacitor\nconst isDesktop = typeof window.poutine?.lanSyncConfigure === 'function'"
    expect(lint(code, 'src/app/deviceClass.ts')).toEqual(['poutine-platform/no-raw-capacitor'])
    expect(lint(code, 'src/platform/someAdapter.ts')).toEqual([])
    expect(lint(code, 'src/components/Panel.tsx')).toEqual(['poutine-platform/no-raw-capacitor', 'poutine-platform/no-platform-inference-from-api'])
    expect(lint(code, 'src/components/Panel.test.tsx')).toEqual([])
  })
})

describe('identifierWords splitting', () => {
  it.each([
    ['XMLHttpRequest', ['xml', 'http', 'request']],
    ['fooBarBaz', ['foo', 'bar', 'baz']],
    ['ABCdEf', ['ab', 'cd', 'ef']],
    ['getHTTP2Url', ['get', 'http2', 'url']],
    ['AAbCCd', ['a', 'ab', 'c', 'cd']],
  ])('splits %s', (name, words) => {
    expect(identifierWords(name)).toEqual(words)
  })

  it('splits a long run of capitals', () => {
    expect(identifierWords(`${'A'.repeat(200_000)}b`)).toHaveLength(2)
  })
})
