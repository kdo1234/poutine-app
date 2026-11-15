import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { generatedArtifactIgnores } from './eslint.ignores.js'
import { deviceClassCapabilityRuleEntries, platformCapabilityRuleEntries, platformSniffAllowlist } from './eslint-rules/platformCapabilityChecks.mjs'
import { platformBoundaryConfigs } from './eslint-rules/platformBoundaries.mjs'
import { noRawFormControlConfig, poutinePlugin } from './eslint-rules/poutineLocalRules.mjs'
import { shellLogicFiles, shellLogicRuleEntries } from './eslint-rules/shellLogic.mjs'
import { actionMenuOwnerFiles, menuItemPrimitiveFiles } from './eslint-rules/menuItemPrimitive.mjs'
import { emptyStatePrimitiveFiles } from './eslint-rules/emptyStatePrimitive.mjs'
import { htmlSinkAllowlist } from './eslint-rules/untrustedContentSinks.mjs'
import { utcDateKeyAllowlist } from './eslint-rules/localDateKeys.mjs'
import { actionIconImportsConfig } from './eslint-rules/actionIcons.mjs'

export default defineConfig([
  globalIgnores(generatedArtifactIgnores),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unsafe-function-type': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
      }],
      'react-refresh/only-export-components': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/use-memo': 'off',
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', 'src/test/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
    },
  },
  // F4 capability model (PHASES-1-9-PLAN.md; docs/ui-component-strategy.md
  // "Platform decisions"): device-class checks must go through
  // isMacDeviceClass/isPhoneDeviceClass/isIPadDeviceClass/isMobileDeviceClass
  // (src/app/deviceClass.ts) rather than a bare `deviceClass === 'mac'`
  // literal, and raw `Capacitor.isNativePlatform()` checks must go through
  // isNativePlatformAvailable() (the read is src/platform/nativePluginAvailability.ts;
  // renderer code uses the re-export in src/app/platformPolicy.ts), and raw navigator/process
  // platform sniffing is reported too (platformSniffSelectors). The selector
  // sets are combined into one `no-restricted-syntax` entry per file — flat
  // config has the last matching block's `rules` value win outright (arrays
  // don't merge across blocks), so splitting these into separate blocks that
  // both set `no-restricted-syntax` would silently drop one set.
  //
  // Exemptions: the capability module itself and tests exercising it
  // directly; src/domain/mobileBuild.ts owns the build-time __PLATFORM__ flag (and
  // src/vite-env.d.ts declares it); src/platform/haptics.ts intentionally
  // `await import('@capacitor/core')` inside the native-platform check itself. That keeps
  // @capacitor/core out of the desktop bundle's eager graph (isNativePlatformAvailable()'s
  // synchronous globalThis.Capacitor read does not) and keeps src/platform from importing
  // src/app (platform-not-app). Migrating it is deferred, not silently dropped.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/app/deviceClass.ts',
      'src/app/deviceClassContext.ts',
      'src/app/platformPolicy.ts',
      'src/platform/nativePluginAvailability.ts',
      'src/platform/haptics.ts',
      'src/domain/mobileBuild.ts',
      'src/vite-env.d.ts',
      '**/*.test.{ts,tsx}',
      'src/test/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...platformCapabilityRuleEntries],
    },
  },
  // APP-3: the files in platformSniffAllowlist may read navigator/process platform (reasons
  // there); the device-class and native-platform selectors still apply. Same rule, so this
  // later block replaces the selector list for these files.
  {
    files: Object.keys(platformSniffAllowlist),
    rules: {
      'no-restricted-syntax': ['error', ...deviceClassCapabilityRuleEntries],
    },
  },
  // APP-1: the app shell composes state and wires hooks; it does not handle strings
  // (including a parseDueDate helper) or hold lists of string constants (eslint-rules/shellLogic.mjs). Flat config keeps only
  // the last matching block's `no-restricted-syntax`, so these files also carry the platform selectors.
  {
    files: shellLogicFiles,
    rules: {
      'no-restricted-syntax': ['error', ...platformCapabilityRuleEntries, ...shellLogicRuleEntries],
    },
  },
  // APP-3: no Capacitor bridge object outside the adapters and no platform
  // inference from host-API presence (the navigator/process sniff bans are the
  // platformCapabilityChecks selectors above). One block per rule; each rule's
  // reasoned allowlist lives in eslint-rules/platformBoundaries.mjs.
  ...platformBoundaryConfigs,
  // UI-1: text buttons are TextButton only (docs/ui-component-strategy.md → TextButton):
  // the raw `button-base button-text` classes may only be spelled by the
  // primitive and its imperative DOM twin.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/components/TextButton.tsx', 'src/components/textButtonDom.ts'],
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/no-raw-text-button': 'error',
    },
  },
  // UI-1: raw <select>/<input>/<textarea> only inside the field primitives (noRawFormControlConfig).
  noRawFormControlConfig,
  // RULE-1 (S1, item 80): every keyboard shortcut is a shortcuts-registry entry read through
  // src/app/keyboardMatch.ts; no accelerator string or `event.key` + metaKey test elsewhere.
  // The generated scope modules are the registry; tests build their own chords.
  {
    files: ['src/**/*.{ts,tsx}', 'electron/**/*.ts'],
    ignores: ['src/menu/*.gen.ts', '**/*.test.{ts,tsx}', '**/*.testkit.{ts,tsx}', 'src/test/**'],
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/no-raw-shortcut': 'error',
    },
  },
  // UI-1: menu rows are MenuItem only (docs/ui-component-strategy.md → MenuItem): a raw
  // `role="menuitem"` element or `button-menu-row` class only inside the primitive. Tests
  // are exempt: their stand-in menu children exercise the containers, not a menu row.
  {
    files: ['src/**/*.tsx'],
    ignores: [...menuItemPrimitiveFiles, '**/*.test.tsx', 'src/test/**/*.tsx'],
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/no-raw-menuitem': 'error',
    },
  },
  // UI-1 (item 77 M1): a menu is ActionMenu or ActionMenuSheet only (docs/ui-component-strategy.md
  // → ActionMenu): a literal `role="menu"` only inside the owner. Tests are exempt.
  {
    files: ['src/**/*.tsx'],
    ignores: [...actionMenuOwnerFiles, '**/*.test.tsx', 'src/test/**/*.tsx'],
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/no-raw-menu': 'error',
    },
  },
  // UI-1 (#8): an empty state is EmptyState and never a loading state; a raw `dock-empty` or
  // `*-empty` element only inside the primitive (docs/ui-component-strategy.md → EmptyState).
  {
    files: ['src/**/*.tsx'],
    ignores: [...emptyStatePrimitiveFiles, '**/*.test.tsx', 'src/test/**/*.tsx'],
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/empty-state-primitive': 'error',
    },
  },
  // UI-1 (#8): one ellipsis style: text that ends in a word and `...` uses `…` instead.
  {
    files: ['src/**/*.{ts,tsx}', 'electron/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'src/test/**/*.{ts,tsx}'],
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/one-ellipsis': 'error',
    },
  },
  // UI-1 (E5): one Edit, Share and Refresh icon, imported from the owner only (eslint-rules/actionIcons.mjs).
  actionIconImportsConfig,
  // SEC-2: untrusted content is rendered inertly — no innerHTML/outerHTML/
  // insertAdjacentHTML/dangerouslySetInnerHTML/document.write. The exemptions
  // and their reasons live in htmlSinkAllowlist.
  {
    files: ['src/**/*.{ts,tsx}', 'electron/**/*.{ts,tsx}'],
    ignores: Object.keys(htmlSinkAllowlist),
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/no-html-sink': 'error',
    },
  },
  // SEC-2: one URL allowlist — a computed href or window.open URL goes through
  // safeExternalUrl (src/domain/safeExternalUrl.ts).
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'src/test/**/*.{ts,tsx}'],
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/no-raw-href': 'error',
    },
  },
  // W4: the app session refuses `fullscreen` and `pointerLock` (electron/browserSessionPolicy.ts
  // appRendererPermissions), and no panel needs them: the window's own full screen is native
  // (View ▸ Enter Full Screen, app:isWindowFullScreen). A panel that needs element full screen
  // or pointer lock allows that permission there first, then lifts this for its file.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'src/test/**/*.{ts,tsx}', 'src/services/deviceStore.ts', 'src/learn/domain/__fixtures__/**'],
    rules: {
      'no-restricted-globals': ['error', { name: 'localStorage', message: 'Browser storage has one owner: src/services/deviceStore.ts (STORE-3).' }],
      'no-restricted-properties': ['error',
        ...['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen', 'requestPointerLock'].map((property) => ({
          property,
          message: 'The app session refuses fullscreen and pointer lock (electron/browserSessionPolicy.ts appRendererPermissions, W4): allow the permission there for this panel first.',
        })),
        { object: 'globalThis', property: 'localStorage', message: 'Browser storage has one owner: src/services/deviceStore.ts (STORE-3).' },
        { object: 'window', property: 'localStorage', message: 'Browser storage has one owner: src/services/deviceStore.ts (STORE-3).' },
        { object: 'self', property: 'localStorage', message: 'Browser storage has one owner: src/services/deviceStore.ts (STORE-3).' },
      ],
    },
  },
  // STORE-5: user dates are local — no `toISOString().slice(0, 10)` day keys
  // outside src/domain/dateKeys.ts. Exemptions and reasons: utcDateKeyAllowlist.
  {
    files: ['src/**/*.{ts,tsx}', 'electron/**/*.{ts,tsx}'],
    ignores: Object.keys(utcDateKeyAllowlist),
    plugins: { poutine: poutinePlugin },
    rules: {
      'poutine/no-utc-date-key': 'error',
    },
  },
])
