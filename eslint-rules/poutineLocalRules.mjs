// The `poutine/*` local ESLint plugin used by eslint.config.js. One plugin
// object for every config block (flat config refuses two different objects
// under the same plugin name). Each rule's message cites the principle ID it
// enforces (docs/technical-guide.md#architecture-principles).

import { noHtmlSinkRule } from './untrustedContentSinks.mjs'
import { noRawHrefRule } from './safeExternalUrls.mjs'
import { noUtcDateKeyRule, utcDateKeyAllowlist } from './localDateKeys.mjs'
import { noRawTextButtonRule } from './textButtonPrimitive.mjs'
import { formControlPrimitiveFiles, noRawFormControlRule } from './formControlPrimitives.mjs'
import { noRawMenuItemRule, noRawMenuRule } from './menuItemPrimitive.mjs'
import { emptyStatePrimitiveRule, oneEllipsisRule } from './emptyStatePrimitive.mjs'
import { noRawShortcutRule } from './noRawShortcut.mjs'

export const poutinePlugin = {
  meta: { name: 'poutine-local-rules' },
  rules: {
    'no-raw-text-button': noRawTextButtonRule,
    'no-raw-form-control': noRawFormControlRule,
    'no-raw-menuitem': noRawMenuItemRule,
    'no-raw-menu': noRawMenuRule,
    'empty-state-primitive': emptyStatePrimitiveRule,
    'one-ellipsis': oneEllipsisRule,
    'no-html-sink': noHtmlSinkRule,
    'no-raw-href': noRawHrefRule,
    'no-utc-date-key': noUtcDateKeyRule,
    'no-raw-shortcut': noRawShortcutRule,
  },
}

// UI-1: form controls are the shared field primitives (docs/ui-component-strategy.md
// "Atom Controls"): raw <select>/<input>/<textarea> only inside the primitives (or the
// `settings-text-input` pattern). Backs the `raw-form-controls` ratchet. One block for
// every config that lints src/ (eslint.config.js and the typechecked ones), so the
// reasoned `eslint-disable-next-line poutine/no-raw-form-control` comments resolve in each.
/**
 * Registers the plugin where the typechecked configs lint src/ and runs the STORE-5 rule (the
 * only one whose reasoned inline disables sit in .ts files), so an `eslint-disable-next-line
 * poutine/no-utc-date-key` resolves there and is reported when it goes unused.
 */
export const poutinePluginRegistration = {
  files: ['src/**/*.{ts,tsx}', 'electron/**/*.{ts,tsx}'],
  ignores: Object.keys(utcDateKeyAllowlist),
  plugins: { poutine: poutinePlugin },
  rules: { 'poutine/no-utc-date-key': 'error' },
}

export const noRawFormControlConfig = {
  files: ['src/**/*.tsx'],
  ignores: [...formControlPrimitiveFiles, '**/*.test.tsx', 'src/test/**/*.tsx'],
  plugins: { poutine: poutinePlugin },
  rules: {
    'poutine/no-raw-form-control': 'error',
  },
}
