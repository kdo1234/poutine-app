import { splitLines } from './lib/splitLines.mjs'
/**
 * Native contract schema: one JSON source per Capacitor plugin
 * (shared/contracts/native/plugins/*.json) and one for the Mac LAN helper
 * stdio protocol (shared/contracts/native/lan-sync-helper.json). The
 * generator (scripts/generate-native-contracts.mjs) turns them into TS types,
 * Swift Codable types and sample fixtures; the scanner below checks the Swift
 * plugin sources against the same schema. See docs/native-contracts.md.
 *
 * Type expressions (the schema DSL):
 * - strings: `string`, `number`, `integer`, `boolean`, `unknown`, `void`,
 *   `null`, `true`, `false`, `'literal'`, `Name` (a key of `types`),
 *   `T[]`, `Record<string, T>`, `A | B`, `(A | B)[]`;
 * - a JSON object is an object type; a key ending in `?` is optional;
 *   `{}` is the empty object; `{ "oneOf": [...] }` is a union of variants;
 * - a one-element JSON array `[T]` is an array of T.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const nativeContractsDir = 'shared/contracts/native'
export const pluginContractsDir = `${nativeContractsDir}/plugins`
export const pluginFixturesDir = `${nativeContractsDir}/fixtures`
export const helperContractPath = `${nativeContractsDir}/lan-sync-helper.json`
export const generatedTsPath = 'src/platform/nativeContracts.generated.ts'
export const generatedSwiftPath = 'ios/PoutineMobileCore/Sources/PoutineMobileCore/NativePluginContracts.generated.swift'
export const generatedHelperSwiftPath = 'mac/BluetoothSyncHelper/Sources/PoutineBluetoothSyncHelperCore/HelperProtocol.generated.swift'
export const helperFixturesPath = `${nativeContractsDir}/fixtures/lan-sync-helper.json`
// W1: the helper contract's `errorClasses` as the PoutineSyncCore enum both platforms set.
export const generatedSyncErrorClassSwiftPath = 'swift/PoutineSyncCore/Sources/PoutineSyncCore/SyncErrorClass.generated.swift'
// E2: the Mac speech helper's stdio protocol (same flat command/event shape).
export const speechHelperContractPath = `${nativeContractsDir}/speech-helper.json`
export const generatedSpeechHelperSwiftPath = 'mac/BluetoothSyncHelper/Sources/PoutineSpeechHelperCore/SpeechHelperProtocol.generated.swift'
// The speech helper contract's `reasonCodes` as the Swift enum both the Mac helper and the iOS plugin set.
export const generatedSpeechReasonCodeSwiftPath = 'ios/PoutineSpeechCore/Sources/PoutineSpeechCore/SpeechAvailabilityReasonCode.generated.swift'
export const speechHelperFixturesPath = `${nativeContractsDir}/fixtures/speech-helper.json`

const primitives = new Set(['string', 'number', 'integer', 'boolean', 'unknown', 'void', 'null'])
const swiftKeywords = new Set(['default', 'extension', 'protocol', 'in', 'is', 'as', 'case', 'class', 'enum', 'func', 'import', 'init', 'let', 'var', 'return', 'self', 'struct', 'switch', 'where', 'while', 'repeat', 'operator', 'internal', 'private', 'public', 'static', 'subscript', 'typealias', 'Type'])

// ---------------------------------------------------------------------------
// Type expression parsing

export function parseType(expr, types = {}, where = 'type') {
  if (Array.isArray(expr)) {
    if (expr.length !== 1) throw new Error(`${where}: an array type is written [T] with exactly one element.`)
    return { k: 'array', items: parseType(expr[0], types, `${where}[]`) }
  }
  if (expr && typeof expr === 'object') {
    const keys = Object.keys(expr).filter((key) => key !== '$comment')
    if (keys.length === 1 && keys[0] === 'oneOf') {
      if (!Array.isArray(expr.oneOf) || expr.oneOf.length < 2) throw new Error(`${where}: oneOf needs at least two variants.`)
      return { k: 'union', options: expr.oneOf.map((variant, index) => parseType(variant, types, `${where}.oneOf[${index}]`)) }
    }
    return {
      k: 'object',
      fields: keys.map((rawKey) => {
        const optional = rawKey.endsWith('?')
        const name = optional ? rawKey.slice(0, -1) : rawKey
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`${where}: invalid field name ${JSON.stringify(rawKey)}.`)
        return { name, optional, type: parseType(expr[rawKey], types, `${where}.${name}`) }
      }),
    }
  }
  if (typeof expr !== 'string') throw new Error(`${where}: unsupported type expression ${JSON.stringify(expr)}.`)
  return parseTypeString(expr.trim(), types, where)
}

function splitTopLevel(text, separator) {
  const parts = []
  let depth = 0
  let quote = null
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = null
      continue
    }
    if (char === '\'') quote = char
    else if (char === '<' || char === '(') depth += 1
    else if (char === '>' || char === ')') depth -= 1
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

function parseTypeString(text, types, where) {
  const union = splitTopLevel(text, '|')
  if (union.length > 1) return { k: 'union', options: union.map((part) => parseTypeString(part, types, where)) }
  if (text.endsWith('[]')) return { k: 'array', items: parseTypeString(text.slice(0, -2).trim(), types, where) }
  if (text.startsWith('(') && text.endsWith(')')) return parseTypeString(text.slice(1, -1).trim(), types, where)
  const record = /^Record<\s*string\s*,(.*)>$/.exec(text)
  if (record) return { k: 'record', values: parseTypeString(record[1].trim(), types, where) }
  if (/^'[^']*'$/.test(text)) return { k: 'literal', value: text.slice(1, -1) }
  if (text === 'true' || text === 'false') return { k: 'literal', value: text === 'true' }
  if (primitives.has(text)) return { k: text }
  if (Object.hasOwn(types, text)) return { k: 'ref', name: text }
  throw new Error(`${where}: unknown type ${JSON.stringify(text)}.`)
}

export function isStringEnum(ir) {
  return ir.k === 'union' && ir.options.every((option) => option.k === 'literal' && typeof option.value === 'string')
}

export function nullableInner(ir) {
  if (ir.k !== 'union') return null
  const rest = ir.options.filter((option) => option.k !== 'null')
  if (rest.length === ir.options.length || rest.length === 0) return null
  return rest.length === 1 ? rest[0] : { k: 'union', options: rest }
}

// ---------------------------------------------------------------------------
// Loading

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, relativePath), 'utf8'))
}

export function loadPluginContracts(root = repoRoot) {
  const dir = path.join(root, pluginContractsDir)
  const sharedTypes = helperSharedTypes(loadHelperContract(root))
  return fs.readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => normalizePluginContract(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')), `${pluginContractsDir}/${file}`, sharedTypes))
}

/**
 * Types the helper contract owns that a plugin contract may name (W1: `SyncErrorClass`, the
 * helper's `errorClasses`): one list, the TS type and the PoutineSyncCore enum of that name.
 */
export function helperSharedTypes(helper) {
  if (!helper?.errorClasses) return {}
  return { SyncErrorClass: helper.errorClasses.map((entry) => `'${entry.code}'`).join(' | ') }
}

export function normalizePluginContract(raw, file = 'contract', sharedTypes = {}) {
  if (typeof raw.plugin !== 'string' || !/^Poutine[A-Za-z]+$/.test(raw.plugin)) throw new Error(`${file}: plugin must be the Capacitor jsName.`)
  if (typeof raw.swiftSource !== 'string') throw new Error(`${file}: swiftSource is required.`)
  for (const name of Object.keys(raw.types ?? {})) {
    if (Object.hasOwn(sharedTypes, name)) throw new Error(`${file}: type ${name} is the helper contract's; name it, do not redeclare it.`)
  }
  const types = { ...sharedTypes, ...raw.types }
  const namedTypes = Object.fromEntries(Object.entries(types).map(([name, expr]) => [name, parseType(expr, types, `${file} types.${name}`)]))
  const methods = Object.entries(raw.methods ?? {}).map(([name, spec]) => ({
    name,
    doc: spec.doc,
    request: spec.request === undefined ? null : parseType(spec.request, types, `${file} ${name}.request`),
    requestOptional: spec.requestOptional === true,
    response: parseType(spec.response ?? 'void', types, `${file} ${name}.response`),
    tsOptional: spec.tsOptional === true,
  }))
  const events = Object.entries(raw.events ?? {}).map(([name, spec]) => ({
    name,
    payload: parseType(spec, types, `${file} events.${name}`),
  }))
  const generatedNames = new Set([
    ...methods.flatMap((method) => [`${method.name}Request`, `${method.name}Response`]),
    ...events.map((event) => `${event.name}Event`),
    'EventMap', 'PluginContract',
  ].map((name) => pascal(name)))
  for (const name of Object.keys(types)) {
    if (generatedNames.has(pascal(name))) throw new Error(`${file}: type ${name} collides with a generated request/response/event name.`)
  }
  return {
    file,
    plugin: raw.plugin,
    swiftSource: raw.swiftSource,
    errors: normalizeErrors(raw.errors, file),
    swiftMethodsFrom: raw.swiftMethodsFrom ?? null,
    swiftJsNameFrom: raw.swiftJsNameFrom ?? null,
    swiftRequestReaders: raw.swiftRequestReaders ?? [],
    namedTypes,
    externalTypes: new Set(Object.keys(sharedTypes)),
    methods,
    events,
  }
}

export function loadHelperContract(root = repoRoot, contractPath = helperContractPath) {
  const file = path.join(root, contractPath)
  if (!fs.existsSync(file)) return null
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  return normalizeHelperContract(raw, contractPath)
}

export function loadSpeechHelperContract(root = repoRoot) {
  return loadHelperContract(root, speechHelperContractPath)
}

export function normalizeHelperContract(raw, where = helperContractPath) {
  const commands = Object.entries(raw.commands).map(([wire, spec]) => ({ wire, swiftCase: spec.swiftCase ?? wire, doc: spec.doc ?? null }))
  const events = Object.entries(raw.events).map(([wire, spec]) => ({ wire, swiftCase: spec.swiftCase ?? wire, doc: spec.doc ?? null }))
  const fieldList = (fields, label) => Object.entries(fields).map(([rawKey, spec]) => {
    const optional = rawKey.endsWith('?')
    const name = optional ? rawKey.slice(0, -1) : rawKey
    if (typeof spec.swift !== 'string' || spec.ts === undefined) throw new Error(`${where}: ${label}.${name} needs swift and ts types.`)
    return { name, optional, swift: spec.swift, ts: spec.ts, sample: spec.sample, doc: spec.doc ?? null, swiftDefault: spec.swiftDefault ?? null }
  })
  return {
    commands,
    events,
    commandFields: fieldList(raw.commandFields, 'commandFields'),
    eventFields: fieldList(raw.eventFields, 'eventFields'),
    rendererOnlyCommands: raw.rendererOnlyCommands ?? [],
    rendererOnlyEvents: raw.rendererOnlyEvents ?? [],
    errorClasses: normalizeErrorClasses(raw.errorClasses, where),
    reasonCodes: normalizeReasonCodes(raw.reasonCodes, where),
  }
}

/** `reasonCodes`: every code a speech availability answer's `reasonCode` carries, each with its doc. */
function normalizeReasonCodes(raw, where) {
  if (raw === undefined) return null
  const codes = Object.entries(raw).map(([code, doc]) => {
    if (!/^[a-z]+(?:-[a-z]+)*$/u.test(code)) throw new Error(`${where}: reason code ${JSON.stringify(code)} is not lowercase words joined by -.`)
    if (typeof doc !== 'string' || !doc.trim()) throw new Error(`${where}: reason code ${code} needs a doc.`)
    const [first, ...rest] = code.split('-')
    return { code, doc, swiftCase: first + rest.map(pascal).join('') }
  })
  if (!codes.length) throw new Error(`${where}: reasonCodes declares no code.`)
  return codes
}

/** `errorClasses` (W1): every class a failure event's `errorClass` names, each with its doc. */
function normalizeErrorClasses(raw, where) {
  if (raw === undefined) return null
  const classes = Object.entries(raw).map(([code, doc]) => {
    if (!/^[a-z]+$/u.test(code)) throw new Error(`${where}: error class ${JSON.stringify(code)} is not one lowercase word.`)
    if (typeof doc !== 'string' || !doc.trim()) throw new Error(`${where}: error class ${code} needs a doc.`)
    return { code, doc }
  })
  if (!classes.length) throw new Error(`${where}: errorClasses declares no class.`)
  return classes
}

// ---------------------------------------------------------------------------
// TypeScript

const pascal = (name) => name.charAt(0).toUpperCase() + name.slice(1)

const errorCodePattern = /^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*$/u

/** `errors`: every code a rejection of this plugin carries, each with the case it names (W2-TS). */
function normalizeErrors(raw, file) {
  if (raw === undefined) return null
  const errors = Object.entries(raw).map(([code, doc]) => {
    if (!errorCodePattern.test(code)) throw new Error(`${file}: error code ${JSON.stringify(code)} must be letters and digits joined by - or _.`)
    if (typeof doc !== 'string' || !doc.trim()) throw new Error(`${file}: error code ${code} needs a sentence saying when it is rejected.`)
    return { code, doc, swiftCase: errorCaseName(code) }
  })
  if (!errors.length) throw new Error(`${file}: errors declares no code.`)
  const cases = new Set(errors.map((error) => error.swiftCase))
  if (cases.size !== errors.length) throw new Error(`${file}: two error codes name the same Swift case.`)
  return errors
}

/** `invalid-request` → `invalidRequest`, `MICROPHONE_BUSY` → `microphoneBusy`, `ENOENT` → `enoent`. */
export function errorCaseName(code) {
  const words = code.split(/[-_]/u).map((word) => (word === word.toUpperCase() ? word.toLowerCase() : word))
  const camel = words.map((word, index) => (index ? pascal(word) : word.charAt(0).toLowerCase() + word.slice(1))).join('')
  return swiftKeywords.has(camel) ? `\`${camel}\`` : camel
}

export function tsTypeName(contract, suffix) {
  return `${contract.plugin}${pascal(suffix)}`
}

export function renderTs(ir, contract) {
  switch (ir.k) {
    case 'string': case 'number': case 'boolean': case 'unknown': case 'void': case 'null':
      return ir.k
    case 'integer':
      return 'number'
    case 'literal':
      return typeof ir.value === 'string' ? `'${ir.value}'` : String(ir.value)
    case 'ref':
      return contract.externalTypes?.has(ir.name) ? ir.name : tsTypeName(contract, ir.name)
    case 'array': {
      const inner = renderTs(ir.items, contract)
      return ir.items.k === 'union' ? `Array<${inner}>` : `${inner}[]`
    }
    case 'record':
      return `Record<string, ${renderTs(ir.values, contract)}>`
    case 'union':
      return ir.options.map((option) => renderTs(option, contract)).join(' | ')
    case 'object':
      if (!ir.fields.length) return 'Record<string, never>'
      return `{ ${ir.fields.map((field) => `${field.name}${field.optional ? '?' : ''}: ${renderTs(field.type, contract)}`).join('; ')} }`
    default:
      throw new Error(`Unknown IR kind ${ir.k}`)
  }
}

export function generateTs(contracts, helper, speechHelper = null) {
  const lines = [
    '// Generated by scripts/generate-native-contracts.mjs from shared/contracts/native/*.json.',
    '// Do not edit by hand - run `npm run native-contracts:generate`.',
    '',
    'export type NativePluginListenerHandle = { remove(): void | Promise<void> }',
    '',
  ]
  for (const contract of contracts) {
    lines.push(`// ---- ${contract.plugin} (${contract.file})`, '')
    for (const [name, ir] of Object.entries(contract.namedTypes)) {
      if (!contract.externalTypes?.has(name)) lines.push(`export type ${tsTypeName(contract, name)} = ${renderTs(ir, contract)}`)
    }
    for (const method of contract.methods) {
      if (method.request) lines.push(`export type ${tsTypeName(contract, `${method.name}Request`)} = ${renderTs(method.request, contract)}`)
      lines.push(`export type ${tsTypeName(contract, `${method.name}Response`)} = ${renderTs(method.response, contract)}`)
    }
    for (const event of contract.events) {
      lines.push(`export type ${tsTypeName(contract, `${event.name}Event`)} = ${renderTs(event.payload, contract)}`)
    }
    if (contract.errors) {
      lines.push(`/** The codes a ${contract.plugin} rejection carries as \`error.code\`. */`)
      lines.push(`export type ${contract.plugin}ErrorCode = ${contract.errors.map((error) => `'${error.code}'`).join(' | ')}`)
    }
    if (contract.events.length) {
      lines.push('', `export type ${contract.plugin}EventMap = {`)
      for (const event of contract.events) lines.push(`  ${event.name}: ${tsTypeName(contract, `${event.name}Event`)}`)
      lines.push('}')
    }
    lines.push('', `export interface ${contract.plugin}PluginContract {`)
    for (const method of contract.methods) {
      if (method.doc) lines.push(`  /** ${method.doc} */`)
      const param = method.request
        ? `options${method.requestOptional ? '?' : ''}: ${tsTypeName(contract, `${method.name}Request`)}`
        : 'options?: Record<string, never>'
      lines.push(`  ${method.name}${method.tsOptional ? '?' : ''}: (${param}) => Promise<${tsTypeName(contract, `${method.name}Response`)}>`)
    }
    if (contract.events.length) {
      lines.push(`  addListener<E extends keyof ${contract.plugin}EventMap>(eventName: E, listenerFunc: (data: ${contract.plugin}EventMap[E]) => void): Promise<NativePluginListenerHandle>`)
      lines.push('  removeAllListeners(): Promise<void>')
    }
    lines.push('}', '')
  }
  lines.push('/** Method and event names per plugin, straight from the contracts. */')
  lines.push('export const nativePluginContracts = {')
  for (const contract of contracts) {
    lines.push(`  ${contract.plugin}: {`)
    lines.push(`    methods: [${contract.methods.map((method) => `'${method.name}'`).join(', ')}],`)
    lines.push(`    events: [${contract.events.map((event) => `'${event.name}'`).join(', ')}],`)
    lines.push(`    errors: [${(contract.errors ?? []).map((error) => `'${error.code}'`).join(', ')}],`)
    lines.push('  },')
  }
  lines.push('} as const', '')
  lines.push('export type NativePluginName = keyof typeof nativePluginContracts', '')
  if (helper) lines.push(...generateHelperTs(helper))
  if (speechHelper) lines.push(...generateSpeechHelperTs(speechHelper))
  return `${lines.join('\n')}`
}

function generateSpeechHelperTs(helper) {
  return [
    `// ---- Mac speech helper stdio protocol (${speechHelperContractPath})`,
    '',
    `export const speechHelperCommandNames = [${helper.commands.map((command) => `'${command.wire}'`).join(', ')}] as const`,
    'export type SpeechHelperCommandName = typeof speechHelperCommandNames[number]',
    `export const speechHelperEventKinds = [${helper.events.map((event) => `'${event.wire}'`).join(', ')}] as const`,
    'export type SpeechHelperEventKind = typeof speechHelperEventKinds[number]',
    ...(helper.reasonCodes ? [
      '',
      '/** The reasons a speech availability answer gives (`reasonCodes` in the contract). TypeScript owns the words. */',
      `export const speechAvailabilityReasonCodes = [${helper.reasonCodes.map((entry) => `'${entry.code}'`).join(', ')}] as const`,
      ...helper.reasonCodes.map((entry) => `/** \`${entry.code}\`: ${entry.doc} */`),
      'export type SpeechAvailabilityReasonCode = (typeof speechAvailabilityReasonCodes)[number]',
    ] : []),
    '',
    '/** One JSON line Electron writes to the speech helper\'s stdin. */',
    'export type SpeechHelperCommandWire = {',
    ...helper.commandFields.map((field) => `  ${field.name}${field.optional ? '?' : ''}: ${field.name === 'command' ? 'SpeechHelperCommandName' : field.ts}`),
    '}',
    '',
    '/** One JSON line the speech helper writes to stdout. */',
    'export type SpeechHelperEventWire = {',
    ...helper.eventFields.map((field) => `  ${field.name}${field.optional ? '?' : ''}: ${field.name === 'kind' ? 'SpeechHelperEventKind' : field.ts}`),
    '}',
    '',
  ]
}

function generateHelperTs(helper) {
  const lines = [
    '// ---- Mac LAN helper stdio protocol (shared/contracts/native/lan-sync-helper.json)',
    '',
    `export const syncHelperCommandNames = [${helper.commands.map((command) => `'${command.wire}'`).join(', ')}] as const`,
    'export type SyncHelperCommandName = typeof syncHelperCommandNames[number]',
    `export const syncHelperEventKinds = [${helper.events.map((event) => `'${event.wire}'`).join(', ')}] as const`,
    'export type SyncHelperEventKind = typeof syncHelperEventKinds[number]',
    '/** Renderer commands the iOS LanSync adapter maps to plugin calls; the Mac helper rejects them. */',
    `export const rendererOnlySyncCommandNames = [${helper.rendererOnlyCommands.map((name) => `'${name}'`).join(', ')}] as const`,
    '/** Event kinds the renderer may synthesize; no native emitter sends them. */',
    `export const rendererOnlySyncEventKinds = [${helper.rendererOnlyEvents.map((name) => `'${name}'`).join(', ')}] as const`,
    '',
    ...(helper.errorClasses ? [
      '/** W1: the classes a failure event\'s `errorClass` names (`errorClasses` in the contract). */',
      `export const syncErrorClasses = [${helper.errorClasses.map((entry) => `'${entry.code}'`).join(', ')}] as const`,
      ...helper.errorClasses.map((entry) => `/** \`${entry.code}\`: ${entry.doc} */`),
      'export type SyncErrorClass = (typeof syncErrorClasses)[number]',
      '',
    ] : []),
    '/** One JSON line Electron writes to the helper\'s stdin. */',
    'export type SyncHelperCommandWire = {',
    ...helper.commandFields.map((field) => `  ${field.name}${field.optional ? '?' : ''}: ${field.name === 'command' ? 'SyncHelperCommandName' : field.ts}`),
    '}',
    '',
    '/** One JSON line the helper writes to stdout. */',
    'export type SyncHelperEventWire = {',
    ...helper.eventFields.map((field) => `  ${field.name}${field.optional ? '?' : ''}: ${field.name === 'kind' ? 'SyncHelperEventKind' : field.ts}`),
    '}',
    '',
  ]
  return lines
}

// ---------------------------------------------------------------------------
// Swift (Codable)

function swiftField(name) {
  return swiftKeywords.has(name) ? `\`${name}\`` : name
}

function swiftCaseName(value) {
  const cleaned = value.replace(/[^A-Za-z0-9]+(.)?/g, (_match, next) => (next ? next.toUpperCase() : ''))
  const camel = cleaned.charAt(0).toLowerCase() + cleaned.slice(1)
  const safe = /^[0-9]/.test(camel) ? `v${camel}` : camel
  return swiftKeywords.has(safe) ? `\`${safe}\`` : safe
}

class SwiftEmitter {
  constructor(contract) {
    this.contract = contract
    this.decls = []
    this.declared = new Map()
    this.namedDone = new Set()
  }

  type(ir, hint) {
    switch (ir.k) {
      case 'string': return 'String'
      case 'number': return 'Double'
      case 'integer': return 'Int'
      case 'boolean': return 'Bool'
      case 'unknown': return 'NativeContractJSON'
      case 'null': return 'NativeContractJSON'
      case 'void': throw new Error('void is only valid as a method response.')
      case 'literal': return typeof ir.value === 'string' ? 'String' : 'Bool'
      case 'ref': return this.named(ir.name)
      case 'array': return `[${this.type(ir.items, `${hint}Item`)}]`
      case 'record': return `[String: ${this.type(ir.values, `${hint}Value`)}]`
      case 'object': return this.struct(hint, ir.fields)
      case 'union': {
        const inner = nullableInner(ir)
        if (inner) return this.type(inner, hint)
        if (isStringEnum(ir)) return this.enumeration(hint, ir.options.map((option) => option.value))
        if (ir.options.every((option) => option.k === 'literal' && typeof option.value === 'boolean')) return 'Bool'
        if (ir.options.every((option) => this.resolve(option).k === 'object')) return this.mergedStruct(hint, ir.options.map((option) => this.resolve(option)))
        return 'NativeContractJSON'
      }
      default: throw new Error(`Unknown IR kind ${ir.k}`)
    }
  }

  resolve(ir) {
    return ir.k === 'ref' ? this.resolve(this.contract.namedTypes[ir.name]) : ir
  }

  named(name) {
    // A helper-contract type (`helperSharedTypes`) is PoutineSyncCore's own enum of that name.
    if (this.contract.externalTypes?.has(name)) {
      this.usesSyncCore = true
      return name
    }
    if (!this.namedDone.has(name)) {
      this.namedDone.add(name)
      this.alias(this.contract.namedTypes[name], name)
    }
    return name
  }

  /** The Swift type for `ir`, always as a type nested in this plugin's namespace. */
  alias(ir, name) {
    const rendered = this.type(ir, name)
    if (rendered === name) return name
    if (!this.declared.has(name)) {
      this.declared.set(name, name)
      this.decls.push(`typealias ${name} = ${rendered}`)
    }
    return name
  }

  enumeration(name, values) {
    if (this.declared.has(name)) return name
    this.declared.set(name, name)
    this.decls.push([
      `enum ${name}: String, Codable, Equatable, Sendable, CaseIterable {`,
      ...values.map((value) => `  case ${swiftCaseName(value)} = ${JSON.stringify(value)}`),
      '}',
    ].join('\n'))
    return name
  }

  isOptional(field) {
    return field.optional || Boolean(nullableInner(field.type)) || field.type.k === 'unknown'
  }

  struct(name, fields) {
    if (this.declared.has(name)) return name
    this.declared.set(name, name)
    const rendered = fields.map((field) => ({ ...field, swift: this.type(field.type, `${name}${pascal(field.name)}`), opt: this.isOptional(field) }))
    this.decls.push(renderSwiftStruct(name, rendered))
    return name
  }

  mergedStruct(name, variants) {
    if (this.declared.has(name)) return name
    this.declared.set(name, name)
    const order = []
    const byName = new Map()
    variants.forEach((variant) => {
      for (const field of variant.fields) {
        if (!byName.has(field.name)) {
          order.push(field.name)
          byName.set(field.name, [])
        }
        byName.get(field.name).push(field)
      }
    })
    const rendered = order.map((fieldName) => {
      const occurrences = byName.get(fieldName)
      const swiftTypes = new Set(occurrences.map((field) => this.type(field.type, `${name}${pascal(fieldName)}`)))
      const swift = swiftTypes.size === 1 ? [...swiftTypes][0] : 'NativeContractJSON'
      const opt = occurrences.length < variants.length || occurrences.some((field) => this.isOptional(field)) || swift === 'NativeContractJSON'
      return { name: fieldName, swift, opt }
    })
    this.decls.push(renderSwiftStruct(name, rendered))
    return name
  }
}

function renderSwiftStruct(name, fields) {
  if (!fields.length) {
    return [`struct ${name}: Codable, Equatable, Sendable {`, '  public init() {}', '}'].join('\n')
  }
  return [
    `struct ${name}: Codable, Equatable, Sendable {`,
    ...fields.map((field) => `  public var ${swiftField(field.name)}: ${field.swift}${field.opt ? '?' : ''}`),
    '',
    `  public init(${fields.map((field) => `${swiftField(field.name)}: ${field.swift}${field.opt ? '? = nil' : ''}`).join(', ')}) {`,
    ...fields.map((field) => `    self.${field.name} = ${swiftField(field.name)}`),
    '  }',
    '}',
  ].join('\n')
}

function indent(text, prefix) {
  return splitLines(text).map((line) => (line ? `${prefix}${line}` : line)).join('\n')
}

const swiftJsonValue = `/// Any JSON value, for schema fields typed \`unknown\`.
public enum NativeContractJSON: Codable, Equatable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([NativeContractJSON])
  case object([String: NativeContractJSON])

  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Double.self) {
      self = .number(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode([NativeContractJSON].self) {
      self = .array(value)
    } else {
      self = .object(try container.decode([String: NativeContractJSON].self))
    }
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case let .bool(value): try container.encode(value)
    case let .number(value): try container.encode(value)
    case let .string(value): try container.encode(value)
    case let .array(value): try container.encode(value)
    case let .object(value): try container.encode(value)
    }
  }
}`

export function fixtureKey(contract, kind, name, part) {
  return kind === 'event' ? `${contract.plugin}/events/${name}` : `${contract.plugin}/methods/${name}/${part}`
}

function swiftErrorCodes(contract) {
  if (!contract.errors) return []
  return [
    '',
    '    /// The codes a rejection of this plugin carries (`errors` in the contract).',
    '    public enum ErrorCode: String, PoutineErrorCode {',
    ...contract.errors.flatMap((error) => [`      /// ${error.doc}`, `      case ${error.swiftCase} = ${JSON.stringify(error.code)}`]),
    '    }',
  ]
}

export function generateSwift(contracts) {
  const out = [
    '// Generated by scripts/generate-native-contracts.mjs from shared/contracts/native/plugins/*.json.',
    '// Do not edit by hand - run `npm run native-contracts:generate`.',
    'import Foundation',
    '',
    swiftJsonValue,
    '',
    '/// Codable request / response / event types for every Capacitor plugin in',
    '/// ios/PoutinePlugins, generated from the same schema as the TS plugin',
    '/// interfaces (src/platform/nativeContracts.generated.ts).',
    'public enum NativePluginContracts {}',
    '',
    '/// A code a plugin\'s contract declares for its rejections (`errors`); each plugin\'s',
    '/// `NativePluginContracts.<Plugin>.ErrorCode` is one, and `CAPPluginCall.reject(_:code:)` takes it.',
    'public protocol PoutineErrorCode: RawRepresentable, CaseIterable, Sendable where RawValue == String {}',
  ]
  const roundTrips = []
  let usesSyncCore = false
  for (const contract of contracts) {
    const emitter = new SwiftEmitter(contract)
    for (const name of Object.keys(contract.namedTypes)) if (!contract.externalTypes?.has(name)) emitter.named(name)
    for (const method of contract.methods) {
      if (method.request) {
        const typeName = emitter.alias(method.request, `${pascal(method.name)}Request`)
        roundTrips.push([fixtureKey(contract, 'method', method.name, 'request'), `${contract.plugin}.${typeName}`])
      }
      if (method.response.k !== 'void') {
        const typeName = emitter.alias(method.response, `${pascal(method.name)}Response`)
        roundTrips.push([fixtureKey(contract, 'method', method.name, 'response'), `${contract.plugin}.${typeName}`])
      }
    }
    for (const event of contract.events) {
      const typeName = emitter.alias(event.payload, `${pascal(event.name)}Event`)
      roundTrips.push([fixtureKey(contract, 'event', event.name), `${contract.plugin}.${typeName}`])
    }
    out.push(
      '',
      'public extension NativePluginContracts {',
      `  /// ${contract.file}`,
      `  enum ${contract.plugin} {`,
      `    public static let jsName = ${JSON.stringify(contract.plugin)}`,
      `    public static let methods: [String] = [${contract.methods.map((method) => JSON.stringify(method.name)).join(', ')}]`,
      `    public static let events: [String] = [${contract.events.map((event) => JSON.stringify(event.name)).join(', ')}]`,
      ...emitter.decls.map((decl) => `\n${indent(decl.replace(/^(struct|enum|typealias) /, 'public $1 '), '    ')}`),
      ...swiftErrorCodes(contract),
      '  }',
      '}',
    )
    usesSyncCore ||= emitter.usesSyncCore === true
  }
  if (usesSyncCore) out.splice(out.indexOf('import Foundation') + 1, 0, 'import PoutineSyncCore')
  out.push(
    '',
    'public extension NativePluginContracts {',
    '  /// Decode-then-encode for every fixture key in shared/contracts/native/fixtures.',
    '  static let fixtureRoundTrips: [String: @Sendable (Data) throws -> Data] = [',
    ...roundTrips.map(([key, typeName]) => `    ${JSON.stringify(key)}: { try JSONEncoder().encode(JSONDecoder().decode(NativePluginContracts.${typeName}.self, from: $0)) },`),
    '  ]',
    '}',
    '',
  )
  return out.join('\n')
}

/** W1: the helper contract's `errorClasses` as PoutineSyncCore's `SyncErrorClass`. */
export function generateSyncErrorClassSwift(helper) {
  return [
    `// Generated by scripts/generate-native-contracts.mjs from ${helperContractPath} (errorClasses).`,
    '// Do not edit by hand - run `npm run native-contracts:generate`.',
    '',
    '/// The class of a sync failure, carried as `errorClass` by the Mac helper\'s failure events and',
    '/// the iOS LanSync events; the renderer\'s syncErrorClass keys on it, never on message text.',
    '/// An error type states its class through `SyncErrorClassifying`.',
    'public enum SyncErrorClass: String, Codable, Equatable, Sendable, CaseIterable {',
    ...helper.errorClasses.flatMap((entry) => [`  /// ${entry.doc}`, `  case ${entry.code}`]),
    '}',
    '',
  ].join('\n')
}

/** The speech helper contract's `reasonCodes` as PoutineSpeechCore's `SpeechAvailabilityReasonCode`. */
export function generateSpeechReasonCodeSwift(helper) {
  return [
    `// Generated by scripts/generate-native-contracts.mjs from ${speechHelperContractPath} (reasonCodes).`,
    '// Do not edit by hand - run `npm run native-contracts:generate`.',
    '',
    '/// Why a speech engine is not ready. Swift sends only the code; the renderer owns the words.',
    'public enum SpeechAvailabilityReasonCode: String, Codable, Equatable, Sendable, CaseIterable {',
    ...helper.reasonCodes.flatMap((entry) => [`  /// ${entry.doc}`, `  case ${entry.swiftCase} = ${JSON.stringify(entry.code)}`]),
    '}',
    '',
  ].join('\n')
}

export function generateHelperSwift(helper, options = {}) {
  const prefix = options.prefix ?? 'SyncHelper'
  const contractPath = options.contractPath ?? helperContractPath
  const imports = options.imports ?? ['Foundation', 'PoutineSyncCore']
  const field = (spec) => `  public var ${swiftField(spec.name)}: ${spec.swift}${spec.optional ? '?' : ''}`
  const docLines = (doc, pad) => (doc ? splitLines(doc).map((line) => `${pad}/// ${line}`) : [])
  const initParams = (fields) => fields.map((spec) => {
    const fallback = spec.swiftDefault ?? (spec.optional ? 'nil' : null)
    return `    ${swiftField(spec.name)}: ${spec.swift}${spec.optional ? '?' : ''}${fallback ? ` = ${fallback}` : ''}`
  }).join(',\n')
  const struct = (name, fields, doc) => [
    ...docLines(doc, ''),
    `public struct ${name}: Codable, Equatable, Sendable {`,
    ...fields.flatMap((spec) => [...docLines(spec.doc, '  '), field(spec)]),
    '',
    '  public init(',
    initParams(fields),
    '  ) {',
    ...fields.map((spec) => `    self.${spec.name} = ${swiftField(spec.name)}`),
    '  }',
    '}',
  ]
  const enumeration = (name, cases, doc) => [
    ...docLines(doc, ''),
    `public enum ${name}: String, Codable, Sendable, CaseIterable {`,
    ...cases.flatMap((entry) => [...docLines(entry.doc, '  '), `  case ${entry.swiftCase}${entry.swiftCase === entry.wire ? '' : ` = ${JSON.stringify(entry.wire)}`}`]),
    '}',
  ]
  return [
    `// Generated by scripts/generate-native-contracts.mjs from ${contractPath}.`,
    '// Do not edit by hand - run `npm run native-contracts:generate`.',
    ...imports.map((name) => `import ${name}`),
    '',
    ...enumeration(`${prefix}CommandName`, helper.commands, 'Commands Electron writes to the helper\'s stdin (one JSON line each).'),
    '',
    ...enumeration(`${prefix}EventKind`, helper.events, 'Events the helper writes to stdout (one JSON line each).'),
    '',
    ...struct(`${prefix}Command`, helper.commandFields, 'One stdin command line.'),
    '',
    ...struct(`${prefix}Event`, helper.eventFields, 'One stdout event line.'),
    '',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Runtime validation (strict: unknown object keys are errors)

export function validateValue(ir, value, contract, at = '$') {
  const typeOf = (candidate) => (candidate === null ? 'null' : Array.isArray(candidate) ? 'array' : typeof candidate)
  switch (ir.k) {
    case 'string': return typeof value === 'string' ? [] : [`${at} should be string`]
    case 'number': return typeof value === 'number' ? [] : [`${at} should be number`]
    case 'integer': return Number.isInteger(value) ? [] : [`${at} should be integer`]
    case 'boolean': return typeof value === 'boolean' ? [] : [`${at} should be boolean`]
    case 'unknown': return []
    case 'null': return value === null ? [] : [`${at} should be null`]
    case 'void': return value === undefined ? [] : [`${at} should be empty`]
    case 'literal': return value === ir.value ? [] : [`${at} should be ${JSON.stringify(ir.value)}`]
    case 'ref': return validateValue(contract.namedTypes[ir.name], value, contract, at)
    case 'array':
      if (!Array.isArray(value)) return [`${at} should be array`]
      return value.flatMap((item, index) => validateValue(ir.items, item, contract, `${at}[${index}]`))
    case 'record':
      if (typeOf(value) !== 'object') return [`${at} should be object`]
      return Object.entries(value).flatMap(([key, item]) => validateValue(ir.values, item, contract, `${at}.${key}`))
    case 'object': {
      if (typeOf(value) !== 'object') return [`${at} should be object`]
      const errors = []
      for (const field of ir.fields) {
        if (!(field.name in value)) {
          if (!field.optional) errors.push(`${at}.${field.name} is required`)
        } else {
          errors.push(...validateValue(field.type, value[field.name], contract, `${at}.${field.name}`))
        }
      }
      const known = new Set(ir.fields.map((field) => field.name))
      for (const key of Object.keys(value)) if (!known.has(key)) errors.push(`${at}.${key} is not in the contract`)
      return errors
    }
    case 'union': {
      const attempts = ir.options.map((option) => validateValue(option, value, contract, at))
      if (attempts.some((errors) => errors.length === 0)) return []
      return attempts.reduce((best, errors) => (errors.length < best.length ? errors : best))
    }
    default: throw new Error(`Unknown IR kind ${ir.k}`)
  }
}

// ---------------------------------------------------------------------------
// Fixtures

export function sampleValue(ir, contract, fieldName = 'value', variant = 0) {
  switch (ir.k) {
    case 'string': return `${fieldName}-sample`
    case 'number': return 1.5
    case 'integer': return 2
    case 'boolean': return true
    case 'unknown': return { sample: 'value' }
    case 'null': return null
    case 'literal': return ir.value
    case 'ref': return sampleValue(contract.namedTypes[ir.name], contract, fieldName, variant)
    case 'array': return [sampleValue(ir.items, contract, fieldName)]
    case 'record': return { key: sampleValue(ir.values, contract, fieldName) }
    case 'object': return Object.fromEntries(ir.fields.map((field) => [field.name, sampleValue(field.type, contract, field.name)]))
    case 'union': {
      const inner = nullableInner(ir)
      if (inner) return sampleValue(inner, contract, fieldName)
      return sampleValue(ir.options[Math.min(variant, ir.options.length - 1)], contract, fieldName)
    }
    default: throw new Error(`Unknown IR kind ${ir.k}`)
  }
}

function variantCount(ir, contract) {
  const resolved = ir.k === 'ref' ? contract.namedTypes[ir.name] : ir
  if (resolved.k === 'union' && !nullableInner(resolved) && !isStringEnum(resolved)) return resolved.options.length
  return 1
}

function samples(ir, contract) {
  return Array.from({ length: variantCount(ir, contract) }, (_unused, index) => sampleValue(ir, contract, 'value', index))
}

export function generatePluginFixtures(contract) {
  const methods = {}
  for (const method of contract.methods) {
    const entry = {}
    if (method.request) entry.request = samples(method.request, contract)
    if (method.response.k !== 'void') entry.response = samples(method.response, contract)
    methods[method.name] = entry
  }
  const events = Object.fromEntries(contract.events.map((event) => [event.name, samples(event.payload, contract)]))
  return {
    $comment: `Generated from ${contract.file} by scripts/generate-native-contracts.mjs. Each list holds one sample per union variant; both the TS and Swift contract tests read these.`,
    plugin: contract.plugin,
    methods,
    events,
  }
}

export function generateHelperFixtures(helper, contractPath = helperContractPath) {
  const sampleOf = (spec) => spec.sample
  const commandBase = Object.fromEntries(helper.commandFields.filter((spec) => spec.sample !== undefined).map((spec) => [spec.name, sampleOf(spec)]))
  const eventBase = Object.fromEntries(helper.eventFields.filter((spec) => spec.sample !== undefined).map((spec) => [spec.name, sampleOf(spec)]))
  return {
    $comment: `Generated from ${contractPath} by scripts/generate-native-contracts.mjs: one stdin line per command and one stdout line per event kind, every field populated. The Swift helper tests decode and re-encode them; the TS tests type them.`,
    commands: helper.commands.map((command) => ({ ...commandBase, command: command.wire })),
    events: helper.events.map((event) => ({ ...eventBase, kind: event.wire })),
  }
}

export function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

// ---------------------------------------------------------------------------
// Swift plugin source scanner

const objcFunc = /@objc\s+(?:public\s+|private\s+|internal\s+|fileprivate\s+)?func\s+(\w+)\s*\(\s*_\s+call\s*:\s*CAPPluginCall\s*\)/g
const anyFunc = /^[^\S\r\n\u2028\u2029]*(?:@\w+\s+)*(?:public\s+|private\s+|internal\s+|fileprivate\s+|static\s+|override\s+|nonisolated\s+)*func\s+\w+/gm
const requestRead = /call\.(?:get(?:String|Int|Bool|Double|Float|Array|Object|Value|Date)|options\?*\[)\(?\s*"(\w+)"/g
const notify = /notifyListeners\(\s*"(\w+)"/g

function objectFieldNames(ir, contract, seen = new Set()) {
  const resolved = ir.k === 'ref' ? contract.namedTypes[ir.name] : ir
  if (!resolved) return []
  if (resolved.k === 'object') return resolved.fields.map((field) => field.name)
  if (resolved.k === 'union') return resolved.options.flatMap((option) => (seen.has(option) ? [] : objectFieldNames(option, contract, new Set([...seen, option]))))
  return []
}

function lineOf(source, index) {
  return splitLines(source.slice(0, index)).length
}

/** Spans of each `@objc func name(_ call: CAPPluginCall)` body (to the next func). */
function methodSpans(source) {
  const starts = [...source.matchAll(anyFunc)].map((match) => match.index)
  const spans = []
  for (const match of source.matchAll(objcFunc)) {
    const next = starts.find((start) => start > match.index + match[0].length) ?? source.length
    spans.push({ name: match[1], start: match.index, end: next })
  }
  return spans
}

/** Top-level string keys of each `call.resolve([...])` dictionary literal. */
function resolveLiterals(source) {
  const found = []
  const opener = /call\.resolve\(\s*\[/g
  for (const match of source.matchAll(opener)) {
    let depth = 1
    let index = match.index + match[0].length
    let inString = false
    const keys = []
    let tokenStart = index
    for (; index < source.length && depth > 0; index += 1) {
      const char = source[index]
      if (inString) {
        if (char === '\\') index += 1
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') {
        if (depth === 1) {
          const rest = source.slice(index)
          const key = /^"(\w+)"\s*:/.exec(rest)
          if (key && /[[,]\s*$/.test(source.slice(tokenStart, index))) keys.push(key[1])
        }
        inString = true
      } else if (char === '[' || char === '(' || char === '{') {
        depth += 1
      } else if (char === ']' || char === ')' || char === '}') {
        depth -= 1
      } else if (char === ',' && depth === 1) {
        tokenStart = index
      }
      if (depth === 1 && (char === '[' || char === ',')) tokenStart = index
    }
    found.push({ index: match.index, keys })
  }
  return found
}

const rejectCall = /\.reject\(/g

/** The argument text of the call whose `(` is at `open`, skipping string literals. */
function callArguments(source, open) {
  let depth = 0
  let inString = false
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (inString) {
      if (char === '\\') index += 1
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '(') depth += 1
    else if (char === ')' && (depth -= 1) === 0) return source.slice(open + 1, index)
  }
  return source.slice(open + 1)
}

/**
 * W2-TS: every rejection carries a code its contract declares. The plugin names its codes as
 * `ErrorCode` (a typealias of the generated `NativePluginContracts.<Plugin>.ErrorCode`), every
 * `.reject(` passes `code:`, every `ErrorCode.<case>` is a declared case, and no other plugin's
 * codes are borrowed.
 */
function rejectionProblems(contract, source) {
  const where = contract.swiftSource
  if (!contract.errors) return /\.reject\(/u.test(source) ? [`${where}: rejects plugin calls, but the contract declares no errors.`] : []
  const problems = []
  const alias = `typealias ErrorCode = NativePluginContracts.${contract.plugin}.ErrorCode`
  if (!source.includes(alias)) problems.push(`${where}: does not declare \`${alias}\`.`)
  for (const match of source.matchAll(rejectCall)) {
    const args = callArguments(source, match.index + match[0].length - 1)
    if (!/\bcode:\s*\S/u.test(args)) problems.push(`${where}:${lineOf(source, match.index)}: rejects without a contract error code; pass code: ErrorCode.<case>.`)
  }
  const cases = new Set(contract.errors.map((error) => error.swiftCase.replace(/`/gu, '')))
  for (const match of source.matchAll(/\bErrorCode\.`?(\w+)(?!\w)`?(?!\s*\()/gu)) {
    if (!cases.has(match[1]) && match[1] !== 'allCases') problems.push(`${where}:${lineOf(source, match.index)}: ErrorCode.${match[1]} is not a code the contract declares.`)
  }
  for (const match of source.matchAll(/NativePluginContracts\.(\w+)\.ErrorCode/gu)) {
    if (match[1] !== contract.plugin) problems.push(`${where}:${lineOf(source, match.index)}: rejects with ${match[1]}'s codes, not ${contract.plugin}'s.`)
  }
  return problems
}

/** Swift files that reject a plugin call but are no contract's `swiftSource` (their codes go unchecked). */
export function rejectingFilesOutsideContracts(contracts, files) {
  const sources = new Set(contracts.map((contract) => contract.swiftSource))
  return files.filter(({ path: file, source }) => !sources.has(file) && /\.reject\(/u.test(source))
    .map(({ path: file }) => `${file}: rejects a plugin call but no contract names it as swiftSource, so its codes go unchecked.`)
}

/**
 * Check one Swift plugin source against its contract. Returns human-readable
 * problems (empty = in contract). Catches: unregistered / extra methods, an
 * `@objc` handler missing, request keys the contract does not declare (e.g. a
 * `paperId` read the contract does not name), resolve keys outside the response type, and
 * undeclared or never-emitted events.
 */
export function scanSwiftPlugin(contract, source) {
  const problems = []
  const where = contract.swiftSource
  const jsName = /jsName\s*=\s*"(\w+)"/.exec(source)?.[1]
  if (contract.swiftJsNameFrom) {
    if (!source.includes(contract.swiftJsNameFrom)) problems.push(`${where}: jsName should come from ${contract.swiftJsNameFrom}.`)
  } else if (jsName !== contract.plugin) {
    problems.push(`${where}: jsName is ${JSON.stringify(jsName)}, contract says ${JSON.stringify(contract.plugin)}.`)
  }

  const contractMethods = contract.methods.map((method) => method.name)
  if (contract.swiftMethodsFrom) {
    if (!source.includes(contract.swiftMethodsFrom)) problems.push(`${where}: pluginMethods should come from ${contract.swiftMethodsFrom}.`)
  } else {
    const registered = [...source.matchAll(/CAPPluginMethod\(\s*name:\s*"(\w+)"/g)].map((match) => match[1])
    for (const name of registered) if (!contractMethods.includes(name)) problems.push(`${where}: registers ${name}, which the contract does not declare.`)
    for (const name of contractMethods) if (!registered.includes(name)) problems.push(`${where}: does not register contract method ${name}.`)
  }
  const spans = methodSpans(source)
  for (const name of contractMethods) {
    if (!spans.some((span) => span.name === name)) problems.push(`${where}: no @objc func ${name}(_ call: CAPPluginCall).`)
  }

  const methodByName = new Map(contract.methods.map((method) => [method.name, method]))
  const allRequestKeys = new Set(contract.methods.flatMap((method) => (method.request ? objectFieldNames(method.request, contract) : [])))
  const allResponseKeys = new Set(contract.methods.flatMap((method) => objectFieldNames(method.response, contract)))
  const spanAt = (index) => spans.find((span) => index >= span.start && index < span.end)

  for (const match of source.matchAll(requestRead)) {
    const key = match[1]
    const span = spanAt(match.index)
    const method = span ? methodByName.get(span.name) : null
    const allowed = method ? new Set(method.request ? objectFieldNames(method.request, contract) : []) : allRequestKeys
    if (!allowed.has(key)) {
      problems.push(`${where}:${lineOf(source, match.index)}: ${method ? `${method.name} reads` : 'reads'} request key ${JSON.stringify(key)}, which ${method ? 'its request type does not declare' : 'no request type declares'}.`)
    }
  }

  for (const literal of resolveLiterals(source)) {
    const span = spanAt(literal.index)
    const method = span ? methodByName.get(span.name) : null
    const allowed = method ? new Set(objectFieldNames(method.response, contract)) : allResponseKeys
    for (const key of literal.keys) {
      if (!allowed.has(key)) problems.push(`${where}:${lineOf(source, literal.index)}: ${method ? `${method.name} resolves` : 'resolves'} key ${JSON.stringify(key)}, which ${method ? 'its response type does not declare' : 'no response type declares'}.`)
    }
  }

  const eventNames = contract.events.map((event) => event.name)
  for (const match of source.matchAll(notify)) {
    if (!eventNames.includes(match[1])) problems.push(`${where}:${lineOf(source, match.index)}: emits ${match[1]}, which the contract does not declare.`)
  }
  for (const name of eventNames) {
    if (!source.includes(`"${name}"`)) problems.push(`${where}: never names contract event ${name}.`)
  }
  problems.push(...rejectionProblems(contract, source))
  return problems
}

export function readRepoFile(relativePath, root = repoRoot) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

export { readJson }
