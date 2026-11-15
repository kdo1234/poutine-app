import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  generatePluginFixtures,
  generateSwift,
  generateSyncErrorClassSwift,
  generateTs,
  helperSharedTypes,
  loadHelperContract,
  loadPluginContracts,
  normalizeHelperContract,
  normalizePluginContract,
  parseType,
  readRepoFile,
  rejectingFilesOutsideContracts,
  repoRoot,
  scanSwiftPlugin,
  validateValue,
} from './native-contracts-lib.mjs'
import { sharedLimitsSwiftPath, sharedLimitsSwiftSource, swiftLimitLiteralHits, validateSharedLimits } from './lib/sharedLimitsSwift.mjs'

const contracts = loadPluginContracts()
const pluginsDir = 'ios/PoutinePlugins/Sources/PoutinePlugins'

function tinyContract(overrides = {}) {
  return normalizePluginContract({
    plugin: 'PoutineTiny',
    swiftSource: 'Tiny.swift',
    methods: {
      readThing: { request: { path: 'string' }, response: { content: 'string', 'size?': 'integer' } },
    },
    events: { thingChanged: { path: 'string' } },
    ...overrides,
  })
}

const tinySource = `
@objc(PoutineTinyPlugin)
public class PoutineTinyPlugin: CAPPlugin, CAPBridgedPlugin {
  public let jsName = "PoutineTiny"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "readThing", returnType: CAPPluginReturnPromise),
  ]

  @objc func readThing(_ call: CAPPluginCall) {
    guard let path = call.getString("path") else { return call.reject("path") }
    notifyListeners("thingChanged", data: ["path": path])
    call.resolve(["content": "x", "size": 1])
  }
}
`

describe('native contract type DSL', () => {
  it('parses primitives, literals, arrays, records, unions and objects', () => {
    const types = { Entry: { path: 'string' } }
    expect(parseType('string')).toEqual({ k: 'string' })
    expect(parseType("'a' | 'b'")).toEqual({ k: 'union', options: [{ k: 'literal', value: 'a' }, { k: 'literal', value: 'b' }] })
    expect(parseType('Entry[]', types)).toEqual({ k: 'array', items: { k: 'ref', name: 'Entry' } })
    expect(parseType('Record<string, unknown>')).toEqual({ k: 'record', values: { k: 'unknown' } })
    expect(parseType('string | null')).toEqual({ k: 'union', options: [{ k: 'string' }, { k: 'null' }] })
    expect(parseType({ 'a?': 'true' })).toEqual({ k: 'object', fields: [{ name: 'a', optional: true, type: { k: 'literal', value: true } }] })
    expect(parseType([{ id: 'string' }]).k).toBe('array')
    expect(() => parseType('Missing')).toThrow('unknown type')
  })

  it('refuses a named type that collides with a generated name', () => {
    expect(() => tinyContract({ types: { ReadThingRequest: { path: 'string' } } })).toThrow('collides')
  })

  it('validates values strictly: missing, extra and mistyped fields fail', () => {
    const contract = tinyContract()
    const request = contract.methods[0].request
    expect(validateValue(request, { path: 'a' }, contract)).toEqual([])
    expect(validateValue(request, {}, contract)).toEqual(['$.path is required'])
    expect(validateValue(request, { path: 'a', paperId: 'x' }, contract)).toEqual(['$.paperId is not in the contract'])
    expect(validateValue(request, { path: 1 }, contract)).toEqual(['$.path should be string'])
  })

  it('generates TS, Swift and fixtures that agree on names', () => {
    const contract = tinyContract()
    const ts = generateTs([contract], null)
    expect(ts).toContain('export type PoutineTinyReadThingRequest = { path: string }')
    expect(ts).toContain('export type PoutineTinyEventMap = {\n  thingChanged: PoutineTinyThingChangedEvent\n}')
    expect(ts).toContain('addListener<E extends keyof PoutineTinyEventMap>(eventName: E')
    const swift = generateSwift([contract])
    expect(swift).toContain('public struct ReadThingRequest: Codable, Equatable, Sendable')
    expect(swift).toContain('"PoutineTiny/methods/readThing/request"')
    expect(generatePluginFixtures(contract).methods.readThing).toEqual({
      request: [{ path: 'path-sample' }],
      response: [{ content: 'content-sample', size: 2 }],
    })
  })
})

describe('sync failure classes (W1, lan-sync-helper.json errorClasses)', () => {
  const helper = loadHelperContract()
  const helperWith = (errorClasses) => normalizeHelperContract({ commands: {}, events: {}, commandFields: {}, eventFields: {}, errorClasses })

  it('declares the five classes the renderer keys on, and every failure field names the class type', () => {
    expect(helper.errorClasses.map((entry) => entry.code)).toEqual(['transient', 'security', 'conflict', 'pairing', 'other'])
    expect(helper.eventFields.find((field) => field.name === 'errorClass')).toMatchObject({ optional: true, swift: 'SyncErrorClass', ts: 'SyncErrorClass' })
    const lanSync = contracts.find((contract) => contract.plugin === 'PoutineLanSync')
    for (const name of ['syncTransportError', 'syncCompleted']) {
      const payload = lanSync.events.find((event) => event.name === name).payload
      expect(payload.fields.find((field) => field.name === 'errorClass')).toEqual({ name: 'errorClass', optional: true, type: { k: 'ref', name: 'SyncErrorClass' } })
    }
  })

  it('generates one TS list and one PoutineSyncCore enum from the contract', () => {
    const ts = generateTs([], helper)
    expect(ts).toContain("export const syncErrorClasses = ['transient', 'security', 'conflict', 'pairing', 'other'] as const")
    expect(ts).toContain('export type SyncErrorClass = (typeof syncErrorClasses)[number]')
    const swift = generateSyncErrorClassSwift(helper)
    expect(swift).toContain('public enum SyncErrorClass: String, Codable, Equatable, Sendable, CaseIterable {')
    for (const code of ['transient', 'security', 'conflict', 'pairing', 'other']) expect(swift).toContain(`  case ${code}\n`)
  })

  it('lets a plugin contract name the helper class type, never redeclare it', () => {
    const shared = helperSharedTypes(helper)
    expect(() => tinyContract({ events: { thingFailed: { errorClass: 'SyncErrorClass' } } })).toThrow('unknown type')
    const withShared = normalizePluginContract({ plugin: 'PoutineTiny', swiftSource: 'Tiny.swift', events: { thingFailed: { errorClass: 'SyncErrorClass' } } }, 'tiny', shared)
    expect(generateTs([withShared], null)).toContain('export type PoutineTinyThingFailedEvent = { errorClass: SyncErrorClass }')
    expect(generateTs([withShared], null)).not.toContain('PoutineTinySyncErrorClass')
    const swift = generateSwift([withShared])
    expect(swift).toContain('import PoutineSyncCore')
    expect(swift).toContain('public var errorClass: SyncErrorClass')
    expect(validateValue(withShared.events[0].payload, { errorClass: 'security' }, withShared)).toEqual([])
    expect(validateValue(withShared.events[0].payload, { errorClass: 'refused' }, withShared)).not.toEqual([])
    expect(() => normalizePluginContract({ plugin: 'PoutineTiny', swiftSource: 'Tiny.swift', types: { SyncErrorClass: 'string' } }, 'tiny', shared)).toThrow('helper contract')
    expect(generateSwift([tinyContract()])).not.toContain('import PoutineSyncCore')
  })

  it('refuses a malformed, undocumented or empty class list', () => {
    expect(() => helperWith({ Transient: 'doc' })).toThrow('lowercase word')
    expect(() => helperWith({ transient: '' })).toThrow('needs a doc')
    expect(() => helperWith({})).toThrow('declares no class')
    expect(helperWith(undefined).errorClasses).toBeNull()
  })
})

describe('Swift plugin scanner', () => {
  it('accepts a plugin that matches its contract', () => {
    expect(scanSwiftPlugin(tinyContract(), tinySource.replace('return call.reject("path")', 'return'))).toEqual([])
  })

  it('flags unregistered methods, undeclared request/response keys and events', () => {
    const drifted = tinySource
      .replace('call.getString("path")', 'call.getString("paperId")')
      .replace('"size": 1', '"bytes": 1')
      .replace('notifyListeners("thingChanged"', 'notifyListeners("thingMoved"')
      .replace('CAPPluginMethod(name: "readThing"', 'CAPPluginMethod(name: "readThings"')
    const problems = scanSwiftPlugin(tinyContract(), drifted).join('\n')
    expect(problems).toContain('registers readThings, which the contract does not declare')
    expect(problems).toContain('does not register contract method readThing')
    expect(problems).toContain('readThing reads request key "paperId"')
    expect(problems).toContain('readThing resolves key "bytes"')
    expect(problems).toContain('emits thingMoved')
    expect(problems).toContain('never names contract event thingChanged')
  })

  const codedContract = () => tinyContract({ errors: { 'invalid-request': 'A required option is missing.', ENOENT: 'The file does not exist.' } })
  const codedSource = tinySource
    .replace('public class', 'private typealias ErrorCode = NativePluginContracts.PoutineTiny.ErrorCode\n\npublic class')
    .replace('call.reject("path")', 'call.reject("path", code: ErrorCode.invalidRequest)')

  it('accepts rejections that carry a declared code (W2-TS)', () => {
    expect(scanSwiftPlugin(codedContract(), codedSource)).toEqual([])
    expect(codedContract().errors.map((error) => error.swiftCase)).toEqual(['invalidRequest', 'enoent'])
    expect(generateTs([codedContract()], null)).toContain("export type PoutineTinyErrorCode = 'invalid-request' | 'ENOENT'")
    expect(generateSwift([codedContract()])).toContain('case invalidRequest = "invalid-request"')
  })

  it.each([
    ['a reject without a code', codedSource.replace(', code: ErrorCode.invalidRequest', ''), 'rejects without a contract error code'],
    ['a reject with a bare string code', codedSource.replace('code: ErrorCode.invalidRequest', '"BAD"'), 'rejects without a contract error code'],
    ['an undeclared case', codedSource.replace('ErrorCode.invalidRequest', 'ErrorCode.notFound'), 'ErrorCode.notFound is not a code the contract declares'],
    ['another plugin\'s codes', codedSource.replace('code: ErrorCode.invalidRequest', 'code: NativePluginContracts.PoutineVault.ErrorCode.failed'), "rejects with PoutineVault's codes"],
    ['no ErrorCode alias', codedSource.replace('private typealias ErrorCode = NativePluginContracts.PoutineTiny.ErrorCode', ''), 'does not declare `typealias ErrorCode'],
  ])('flags %s', (_name, source, problem) => {
    expect(scanSwiftPlugin(codedContract(), source).join('\n')).toContain(problem)
  })

  it('flags a rejecting plugin whose contract declares no errors, and a rejecting file outside every contract', () => {
    expect(scanSwiftPlugin(tinyContract(), tinySource).join('\n')).toContain('the contract declares no errors')
    expect(rejectingFilesOutsideContracts([tinyContract()], [{ path: 'Other.swift', source: tinySource }, { path: 'Tiny.swift', source: tinySource }]))
      .toEqual(['Other.swift: rejects a plugin call but no contract names it as swiftSource, so its codes go unchecked.'])
  })

  it('refuses a malformed or undocumented error code', () => {
    expect(() => tinyContract({ errors: { 'bad code': 'x' } })).toThrow('must be letters and digits')
    expect(() => tinyContract({ errors: { failed: '' } })).toThrow('needs a sentence')
  })
})

describe('Capacitor plugin contracts (shared/contracts/native/plugins)', () => {
  it('has a contract for every Capacitor plugin in ios/PoutinePlugins', () => {
    const pluginFiles = fs.readdirSync(path.join(repoRoot, pluginsDir))
      .filter((file) => file.endsWith('.swift'))
      .filter((file) => /CAPBridgedPlugin/.test(fs.readFileSync(path.join(repoRoot, pluginsDir, file), 'utf8')))
      .map((file) => `${pluginsDir}/${file}`)
      .sort()
    expect(contracts.map((contract) => contract.swiftSource).sort()).toEqual(pluginFiles)
  })

  it.each(contracts.map((contract) => [contract.plugin, contract]))('%s Swift source matches its contract', (_name, contract) => {
    expect(scanSwiftPlugin(contract, readRepoFile(contract.swiftSource))).toEqual([])
  })

  it('every generated fixture validates against its schema', () => {
    for (const contract of contracts) {
      const fixtures = JSON.parse(readRepoFile(`shared/contracts/native/fixtures/${contract.plugin}.json`))
      for (const method of contract.methods) {
        for (const request of fixtures.methods[method.name].request ?? []) expect(validateValue(method.request, request, contract)).toEqual([])
        for (const response of fixtures.methods[method.name].response ?? []) expect(validateValue(method.response, response, contract)).toEqual([])
      }
      for (const event of contract.events) {
        for (const payload of fixtures.events[event.name]) expect(validateValue(event.payload, payload, contract)).toEqual([])
      }
    }
  })
})

describe('paper editor paperId contract (Phase 0 regression)', () => {
  const page = contracts.find((contract) => contract.plugin === 'PoutinePaperEditor')
  const pageSource = readRepoFile(page.swiftSource)

  it('fails when the Swift plugin reads the legacy paperId key directly', () => {
    const regressed = pageSource.replace(
      'PaperEditorBridgeContract.OpenRequest(lookup: { call.options?[$0] })',
      'PaperEditorBridgeContract.OpenRequest(body: ["paperId": call.getString("pageId") ?? ""])',
    )
    expect(regressed).not.toBe(pageSource)
    expect(scanSwiftPlugin(page, regressed).join('\n')).toContain('reads request key "pageId"')
  })

  it('fails when the Swift plugin stops registering its methods from the contract', () => {
    const regressed = pageSource.replace('PaperEditorBridgeContract.methodNames', '["open", "openPage"]')
    expect(scanSwiftPlugin(page, regressed).join('\n')).toContain('pluginMethods should come from PaperEditorBridgeContract.methodNames')
  })

  it('fails when a message or event names the paper paperId instead of paperId', () => {
    const open = page.methods.find((method) => method.name === 'openPaper')
    const saved = page.events.find((event) => event.name === 'paperSaved')
    const openFixture = JSON.parse(readRepoFile('shared/contracts/paper-editor/request.open.json'))
    const savedFixture = JSON.parse(readRepoFile('shared/contracts/paper-editor/event.paperSaved.json'))
    expect(validateValue(open.request, openFixture.payload, page)).toEqual([])
    expect(validateValue(saved.payload, savedFixture.payload, page)).toEqual([])
    const { paperId, ...rest } = openFixture.payload
    expect(validateValue(open.request, { ...rest, pageId: paperId }, page)).toEqual(['$.paperId is required', '$.pageId is not in the contract'])
  })

  it('keeps the paper-editor contract manifest in step with the plugin contract', () => {
    const manifest = JSON.parse(readRepoFile('shared/contracts/paper-editor/contract.json'))
    expect(manifest.methods).toEqual(page.methods.map((method) => method.name))
    expect(manifest.events).toEqual(page.events.map((event) => event.name))
  })
})

describe('shared byte limits', () => {
  const limits = JSON.parse(readRepoFile('shared/contracts/limits.json'))

  it('emits every limits.json key as a Swift constant', () => {
    validateSharedLimits(limits)
    const swift = sharedLimitsSwiftSource(limits)
    for (const [key, number] of Object.entries(limits)) {
      if (key === '$comment') continue
      expect(swift).toContain(`public static let ${key} = ${number}`)
    }
    expect(fs.readFileSync(path.join(repoRoot, sharedLimitsSwiftPath), 'utf8')).toBe(swift)
  })

  it('finds a Swift literal that spells a shared limit', () => {
    const product = 'let maxBytes = 20 * 1000 * 1000'
    expect(swiftLimitLiteralHits(product, limits)).toEqual([{ line: 1, text: product, key: 'remoteImageMaxBytes' }])
    expect(swiftLimitLiteralHits('let maxBytes = 50_000_000', limits).map((hit) => hit.key)).toEqual(['maxSourceBytes'])
    expect(swiftLimitLiteralHits('let maxBytes = SharedLimits.remoteImageMaxBytes // 20000000\nlet b = 1000', limits)).toEqual([])
  })

  it('no Swift source outside the generated file repeats a shared limit', () => {
    const roots = ['swift', 'mac', 'ios']
    const files = []
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`
        if (entry.isDirectory()) {
          if (!['.build', 'DerivedData', 'node_modules', 'Tests', 'public'].includes(entry.name)) walk(rel)
        } else if (entry.name.endsWith('.swift') && entry.name !== 'Package.swift' && !entry.name.endsWith('.generated.swift')) files.push(rel)
      }
    }
    for (const root of roots) if (fs.existsSync(path.join(repoRoot, root))) walk(root)
    const found = files.flatMap((file) =>
      swiftLimitLiteralHits(readRepoFile(file), limits).map((hit) => `${file}:${hit.line} ${hit.key}`),
    )
    expect(found).toEqual([])
  })

  it('refuses an unknown limits.json key', () => {
    expect(() => validateSharedLimits({ ...limits, notALimit: 1 })).toThrow('unknown key notALimit')
  })
})
