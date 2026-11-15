// Shared `no-restricted-syntax` selectors enforcing Poutine's capability
// model (docs/ui-component-strategy.md "Platform decisions";
// PHASES-1-9-PLAN.md slice F4): device-class and native-platform checks must
// go through the capability module — `isMacDeviceClass` / `isPhoneDeviceClass`
// / `isIPadDeviceClass` / `isMobileDeviceClass` (src/app/deviceClass.ts) and
// `isNativePlatformAvailable` (read in src/platform/nativePluginAvailability.ts,
// re-exported by src/app/platformPolicy.ts) — instead of a bare
// `deviceClass === 'mac'` literal comparison or a raw
// `Capacitor.isNativePlatform()` call or a navigator/process platform sniff
// scattered through feature code. A
// platform added later (e.g. Windows/Android) then only needs the capability
// module updated, not every call site.
//
// The one owner of the navigator/process platform-sniff bans; the Capacitor-bridge and
// API-presence bans are eslint-rules/platformBoundaries.mjs.
//
// Imported by both eslint.config.js (to enforce it) and
// platformCapabilityChecks.test.mjs (to unit-test the selectors against
// fixtures, independent of which real files have been migrated).

const deviceClassLiteralPattern = '/^(mac|ipad|iphone)$/'

const deviceClassLiteralMessage =
  "APP-3 (platform code stays behind boundaries): bare deviceClass literal check. Use isMacDeviceClass/isPhoneDeviceClass/isIPadDeviceClass/isMobileDeviceClass " +
  "from src/app/deviceClass.ts instead (PHASES-1-9-PLAN.md slice F4)."

export const deviceClassLiteralSelectors = [
  {
    selector: `BinaryExpression[operator=/^(===|!==)$/][left.name='deviceClass'][right.type='Literal'][right.value=${deviceClassLiteralPattern}]`,
    message: deviceClassLiteralMessage,
  },
  {
    selector: `BinaryExpression[operator=/^(===|!==)$/][left.property.name='deviceClass'][right.type='Literal'][right.value=${deviceClassLiteralPattern}]`,
    message: deviceClassLiteralMessage,
  },
  {
    selector: `BinaryExpression[operator=/^(===|!==)$/][right.name='deviceClass'][left.type='Literal'][left.value=${deviceClassLiteralPattern}]`,
    message: deviceClassLiteralMessage,
  },
  {
    selector: `BinaryExpression[operator=/^(===|!==)$/][right.property.name='deviceClass'][left.type='Literal'][left.value=${deviceClassLiteralPattern}]`,
    message: deviceClassLiteralMessage,
  },
]

export const nativePlatformSelectors = [
  {
    selector: "MemberExpression[property.name='isNativePlatform']",
    message:
      "APP-3 (platform code stays behind boundaries): bare Capacitor.isNativePlatform() check. Use isNativePlatformAvailable() from src/app/platformPolicy.ts " +
      "(the read is src/platform/nativePluginAvailability.ts) instead (PHASES-1-9-PLAN.md slice F4).",
  },
  {
    selector: "Identifier[name='__PLATFORM__']",
    message:
      "APP-3 (platform code stays behind boundaries): raw __PLATFORM__ read. Use isMobileBuild() from src/domain/mobileBuild.ts, " +
      "the one owner of the build-time platform flag.",
  },
]

const platformSniffMessage =
  "APP-3 (platform code stays behind boundaries): raw platform sniffing (navigator.platform / userAgent / userAgentData, process.platform). " +
  "Use the device class (src/app/deviceClass.ts) or the capability model (src/app/platformPolicy.ts); a genuine exemption goes in " +
  "platformSniffAllowlist (eslint-rules/platformCapabilityChecks.mjs) with a reason."

const sniffedNavigatorMembers = '/^(platform|userAgent|userAgentData)$/'

export const platformSniffSelectors = [
  { selector: `MemberExpression[object.name='navigator'][property.name=${sniffedNavigatorMembers}]`, message: platformSniffMessage },
  { selector: `MemberExpression[object.property.name='navigator'][property.name=${sniffedNavigatorMembers}]`, message: platformSniffMessage },
  { selector: "MemberExpression[object.name='process'][property.name='platform']", message: platformSniffMessage },
]

// Files under src/ that may read the raw platform, each with its reason. eslint.config.js
// gives them the device-class and native-platform selectors only.
export const platformSniffAllowlist = {
  'src/services/runtimeDiagnostics.ts': 'records the user agent in diagnostic exports and lifecycle entries (diagnosticUserAgent(), also used by main.tsx); nothing branches on it.',
}

export const deviceClassCapabilityRuleEntries = [...deviceClassLiteralSelectors, ...nativePlatformSelectors]

/** Everything the rule enforces outside platformSniffAllowlist. */
export const platformCapabilityRuleEntries = [...deviceClassCapabilityRuleEntries, ...platformSniffSelectors]
