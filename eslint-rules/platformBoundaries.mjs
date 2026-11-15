// `poutine-platform/*` (APP-3, docs/technical-guide.md#architecture-principles):
// platform code stays behind Electron main, preload, service or adapter
// boundaries, and renderer code (src/) asks the capability model
// (src/app/deviceClass.ts, src/app/platformPolicy.ts,
// src/platform/nativePluginAvailability.ts) instead of sniffing the host:
//
//   (The navigator/process platform-sniff bans are platformSniffSelectors in
//   eslint-rules/platformCapabilityChecks.mjs, the one owner of those.)
//   - no-raw-capacitor            the `Capacitor` bridge object: importing it
//                                 from `@capacitor/core`, `X.Capacitor`, or
//                                 `Capacitor.*`, outside the adapter modules.
//                                 (`registerPlugin` plugin wrappers are fine.)
//   - no-platform-inference-from-api
//                                 deciding the platform from whether a host API
//                                 exists. Detected as an API-presence test —
//                                 `typeof a.b === 'function'|'object'`,
//                                 `typeof a.b !== 'undefined'`, `Boolean(a.b)`,
//                                 `!!a.b`, `a.b != null`, `'b' in a` — that feeds
//                                 a platform-named binding, property, assignment
//                                 or function (a name with a camelCase word such
//                                 as desktop, electron, mobile, ios, ipad,
//                                 iphone, mac, android, platform). Plain feature
//                                 detection (`api.x?.()`, `if (api.x) api.x()`)
//                                 stays allowed: the capability is the method.
//
// Every rule has its own reasoned allowlist; eslint.config.js turns each
// allowlist into that rule's `ignores` (platformBoundaryConfigs below).
// Imported by eslint.config.js and platformBoundaries.test.mjs.

const app3 = 'APP-3 (platform code stays behind boundaries)'

export const platformBoundaryMessages = {
  rawCapacitor:
    `${app3}: the Capacitor bridge object is used only by the adapter modules. ` +
    'Use isNativePlatformAvailable() (src/app/platformPolicy.ts), isNativePluginAvailable() (src/platform/nativePluginAvailability.ts) ' +
    'or a src/platform adapter; an exemption goes in rawCapacitorAllowlist (eslint-rules/platformBoundaries.mjs) with a reason.',
  platformInference:
    `${app3}: do not infer the platform from whether a host API exists. ` +
    'Name the capability in src/app/platformPolicy.ts (e.g. lanSyncBackgroundDriver()) and ask it; ' +
    'an exemption goes in platformInferenceAllowlist (eslint-rules/platformBoundaries.mjs) with a reason.',
}

const testFiles = {
  '**/*.test.{ts,tsx}': 'tests stub the host (navigator, process, Capacitor, bridges) to exercise the capability model.',
  'src/test/**/*.{ts,tsx}': 'shared test harness, not shipped renderer code.',
}

export const rawCapacitorAllowlist = {
  ...testFiles,
  'src/platform/**/*.{ts,tsx}': 'the native adapter boundary: Capacitor plugin adapters and the plugin-availability owner live here.',
  'src/app/platformPolicy.ts': 'the renderer capability owner: re-exports isNativePlatformAvailable; the Capacitor read lives in nativePluginAvailability.',
}

export const platformInferenceAllowlist = {
  ...testFiles,
  'src/app/platformPolicy.ts': 'the capability owner: turns host bridges into named capabilities (e.g. lanSyncBackgroundDriver).',
  'src/app/deviceClass.ts': 'the device-class owner.',
  'src/platform/**/*.{ts,tsx}': 'the native/host adapter boundary: adapters probe the bridges they wrap.',
}

const platformWords = new Set(['desktop', 'electron', 'mobile', 'ios', 'ipados', 'ipad', 'iphone', 'mac', 'macos', 'android', 'platform', 'windows', 'linux'])

function memberName(node) {
  if (node?.type !== 'MemberExpression') return null
  if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null
  return node.property.type === 'Literal' && typeof node.property.value === 'string' ? node.property.value : null
}

function unwrap(node) {
  let current = node
  while (current && (current.type === 'ChainExpression' || current.type === 'TSNonNullExpression' || current.type === 'TSAsExpression')) {
    current = current.expression
  }
  return current
}

/** Splits `desktopHelperOwnsLanSync` / `IS_IOS_HOST` into lower-case words. */
export function identifierWords(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])(?=[A-Z][a-z])/g, '$1 ')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase())
}

/** A name with a platform word; adjacent words are joined too (`isIPad` → i + pad → ipad). */
export function isPlatformName(name) {
  if (typeof name !== 'string') return false
  const words = identifierWords(name)
  return words.some((word, index) => platformWords.has(word) || platformWords.has(word + (words[index + 1] ?? '')))
}

function isMemberTarget(node) {
  const target = unwrap(node)
  return target?.type === 'MemberExpression'
}

const presenceTypeofValues = new Set(['function', 'object', 'undefined'])

/** One API-presence test: typeof/Boolean/!!/!= null/`in` on a host member. */
function isPresenceTest(node) {
  const expr = unwrap(node)
  if (!expr) return false
  if (expr.type === 'BinaryExpression') {
    if (expr.operator === 'in') return expr.left.type === 'Literal' && typeof expr.left.value === 'string'
    if (!['===', '!==', '==', '!='].includes(expr.operator)) return false
    const [typeofSide, other] = expr.left.type === 'UnaryExpression' ? [expr.left, expr.right] : [expr.right, expr.left]
    if (typeofSide.type === 'UnaryExpression' && typeofSide.operator === 'typeof') {
      return isMemberTarget(typeofSide.argument) && other.type === 'Literal' && presenceTypeofValues.has(other.value)
    }
    const isNullish = (side) => (side.type === 'Literal' && side.value === null) || (side.type === 'Identifier' && side.name === 'undefined')
    if (isNullish(expr.right)) return isMemberTarget(expr.left)
    if (isNullish(expr.left)) return isMemberTarget(expr.right)
    return false
  }
  if (expr.type === 'CallExpression' && expr.callee.type === 'Identifier' && expr.callee.name === 'Boolean') {
    return expr.arguments.length === 1 && isMemberTarget(expr.arguments[0])
  }
  if (expr.type === 'UnaryExpression' && expr.operator === '!' && unwrap(expr.argument)?.type === 'UnaryExpression' && unwrap(expr.argument).operator === '!') {
    return isMemberTarget(unwrap(expr.argument).argument)
  }
  return false
}

/** True when the expression is, or is a `&&`/`||`/`!` combination containing, a presence test. */
function containsPresenceTest(node) {
  const expr = unwrap(node)
  if (!expr) return false
  if (isPresenceTest(expr)) return true
  if (expr.type === 'LogicalExpression') return containsPresenceTest(expr.left) || containsPresenceTest(expr.right)
  if (expr.type === 'UnaryExpression' && expr.operator === '!') return containsPresenceTest(expr.argument)
  return false
}

function bindingName(node) {
  if (!node) return null
  if (node.type === 'Identifier') return node.name
  if (node.type === 'MemberExpression') return memberName(node)
  return null
}

function propertyKeyName(node) {
  if (node.computed) return node.key.type === 'Literal' ? node.key.value : null
  return node.key.type === 'Identifier' ? node.key.name : node.key.type === 'Literal' ? node.key.value : null
}

/** Returned expressions of a function: the arrow's expression body or each `return` in its own body. */
function returnedExpressions(fn) {
  if (fn.body.type !== 'BlockStatement') return [fn.body]
  const found = []
  const visit = (statement) => {
    if (!statement || typeof statement !== 'object') return
    if (statement.type === 'ReturnStatement') { if (statement.argument) found.push(statement.argument); return }
    if (/Function/.test(statement.type) || statement.type === 'ClassBody') return
    for (const key of ['body', 'consequent', 'alternate', 'block', 'handler', 'finalizer', 'cases']) {
      const child = statement[key]
      if (Array.isArray(child)) child.forEach(visit)
      else if (child && typeof child === 'object') visit(child)
    }
  }
  visit(fn.body)
  return found
}

function functionName(fn) {
  if (fn.id?.name) return fn.id.name
  const parent = fn.parent
  if (parent?.type === 'VariableDeclarator') return bindingName(parent.id)
  if (parent?.type === 'Property' || parent?.type === 'MethodDefinition') return propertyKeyName(parent)
  return null
}

export const noRawCapacitorRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep the Capacitor bridge object inside the adapter modules (APP-3).' },
    schema: [],
    messages: { rawCapacitor: platformBoundaryMessages.rawCapacitor },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: 'rawCapacitor' })
    return {
      ImportSpecifier(node) {
        const imported = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value
        if (imported === 'Capacitor' && node.parent.source.value === '@capacitor/core') report(node)
      },
      MemberExpression(node) {
        if (memberName(node) === 'Capacitor') report(node)
        else if (node.object.type === 'Identifier' && node.object.name === 'Capacitor') report(node)
      },
      'ObjectPattern > Property'(node) {
        if (propertyKeyName(node) === 'Capacitor') report(node)
      },
    }
  },
}

export const noPlatformInferenceFromApiRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid inferring the platform from host-API presence (APP-3).' },
    schema: [],
    messages: { platformInference: platformBoundaryMessages.platformInference },
  },
  create(context) {
    const check = (name, value, node) => {
      if (isPlatformName(name) && containsPresenceTest(value)) context.report({ node, messageId: 'platformInference' })
    }
    const checkFunction = (fn) => {
      const name = functionName(fn)
      if (!isPlatformName(name)) return
      for (const returned of returnedExpressions(fn)) check(name, returned, returned)
    }
    return {
      VariableDeclarator(node) {
        if (node.init && node.init.type !== 'ArrowFunctionExpression' && node.init.type !== 'FunctionExpression') check(bindingName(node.id), node.init, node)
      },
      AssignmentExpression(node) {
        check(bindingName(node.left), node.right, node)
      },
      Property(node) {
        if (node.parent.type === 'ObjectExpression' && node.value.type !== 'ArrowFunctionExpression' && node.value.type !== 'FunctionExpression') check(propertyKeyName(node), node.value, node)
      },
      FunctionDeclaration: checkFunction,
      FunctionExpression: checkFunction,
      ArrowFunctionExpression: checkFunction,
    }
  },
}

export const poutinePlatformPlugin = {
  meta: { name: 'poutine-platform-rules' },
  rules: {
    'no-raw-capacitor': noRawCapacitorRule,
    'no-platform-inference-from-api': noPlatformInferenceFromApiRule,
  },
}

export const platformBoundaryAllowlists = {
  'no-raw-capacitor': rawCapacitorAllowlist,
  'no-platform-inference-from-api': platformInferenceAllowlist,
}

// One flat-config block per rule so each rule's allowlist exempts only that ban.
export const platformBoundaryConfigs = Object.entries(platformBoundaryAllowlists).map(([rule, allowlist]) => ({
  files: ['src/**/*.{ts,tsx}'],
  ignores: Object.keys(allowlist),
  plugins: { 'poutine-platform': poutinePlatformPlugin },
  rules: { [`poutine-platform/${rule}`]: 'error' },
}))
