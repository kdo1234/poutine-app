import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'
import { generate, mergeAllKinds, mergeTypeDefaults, readRawKinds } from './generate-kinds.mjs'
import { ruleExpressionIdentifiers } from '../src/domain/ruleExpression.ts'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const rulesRoot = path.join(repoRoot, 'shared/poutine-rules')
export const generatedNavigationDocPath = path.join(repoRoot, 'docs/navigation-registry.generated.md')
export const generatedQuickCaptureTsPath = path.join(repoRoot, 'src/domain/quickCaptureRules.generated.ts')
export const generatedQuickCaptureSwiftPath = path.join(repoRoot, 'ios/PoutineMobileCore/Sources/PoutineCapture/QuickCaptureRules.generated.swift')
// In PoutineSyncCore (public) so every Swift package — the iOS plugins, PoutineMobileCore,
// PoutineGitCore — reads kind folders from the registry instead of hand-written names.
// What native capture needs to write its records:
// each captured kind's format, id prefix, folders and field keys, from the object schemas.
export const generatedCaptureRecordSchemasSwiftPath = path.join(repoRoot, 'ios/PoutineMobileCore/Sources/PoutineCapture/CaptureRecordSchemas.generated.swift')
/** The kinds native capture writes (CaptureObjectFiles.swift). */
// The field-level merge policy (kind TOML field `merge` and settings/*.settings.toml, resolved
// against the object schemas), read by the one merge engine (the TS save boundary; Swift through
// the JavaScriptCore bundle).
export const generatedMergePolicyTsPath = path.join(repoRoot, 'src/domain/mergePolicy.generated.ts')

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

export function readYaml(filePath) {
  return yaml.load(fs.readFileSync(filePath, 'utf8'))
}

/** Capability files the iOS bundle embeds. Linux is composed in src/domain/poutineRules.ts and is not part of this bundle. */
export function readPlatformCapabilities(root = rulesRoot) {
  const dir = path.join(root, 'rules/capabilities')
  const platforms = {}
  for (const name of ['mac', 'windows', 'ipad', 'iphone']) {
    platforms[name] = readYaml(path.join(dir, `${name}.yaml`))
  }
  return { platforms }
}

/** Descriptor kind ids, in generate() order. This file's only kind set. */
function objectKindIds(kindsJson) {
  return Object.keys(kindsJson.kinds)
}

export function loadRulePackage() {
  const { errors, json } = generate(path.join(repoRoot, 'kinds'))
  if (errors.length) throw new Error(`kinds: ${errors.join('; ')}`)
  /** The shape the builders already read, from the kind JSON. `x-poutine` is the schema; `allOf` carries the format constant. */
  const objectKinds = objectKindIds(json)
  const objectSchemas = Object.fromEntries(objectKinds.map((kind) => {
    const schema = json.kinds[kind].schema
    return [kind, { 'x-poutine': schema, allOf: [{ properties: { format: { const: schema.format } } }] }]
  }))
  const entries = Object.values(json.kinds)
  const navigationFile = readYaml(path.join(rulesRoot, 'rules/navigation-registry.yaml'))
  return {
    kindsJson: json,
    kindsRaw: readRawKinds(path.join(repoRoot, 'kinds')),
    objectSchemas,
    taskList: readYaml(path.join(rulesRoot, 'rules/task-list.yaml')),
    saveTransforms: { saveTransforms: Object.fromEntries(entries.filter((e) => e.kindPolicy.saveTransforms).map((e) => [e.kind, e.kindPolicy.saveTransforms])) },
    objectActions: { ...readYaml(path.join(rulesRoot, 'rules/object-actions.yaml')), objects: Object.fromEntries(entries.map((e) => [e.kind, e.actions])) },
    objectPanels: { objectPanels: Object.fromEntries(entries.map((e) => [e.kind, e.panel])) },
    previewMetadata: { preview: Object.fromEntries(entries.filter((e) => e.preview.length).map((e) => [e.kind, { items: e.preview }])) },
    platformCapabilities: readPlatformCapabilities(rulesRoot),
    navigationRegistry: { ...navigationFile, objects: { chats: json.records.chat.navigation, ...Object.fromEntries(entries.map((e) => [e.pluralId, e.navigation])), ...navigationFile.objects } },
    quickCapture: { ...readYaml(path.join(rulesRoot, 'rules/quick-capture.yaml')), objectKinds: Object.fromEntries(Object.entries(json.kinds).filter(([, entry]) => entry.kindPolicy?.capture?.label).sort(([a], [b]) => (a < b ? -1 : 1)).map(([kind, { kindPolicy: { capture: { swiftConstants: _constants, ...capture } } }]) => [kind, capture])) },
    merge: { version: 1, files: vaultFilesFromSettingsTable() },
    menuActions: readYaml(path.join(rulesRoot, 'rules/menu-actions.yaml')),
  }
}

export function validateRulePackage(pkg) {
  const errors = []
  validateObjectSchemas(pkg, errors)
  validateRuleScopes(pkg, errors)
  validateObjectPanels(pkg, errors)
  validateRuleExpressions(pkg.platformCapabilities, errors)
  validateRuleExpressions(pkg.navigationRegistry, errors)
  validateQuickCapture(pkg.quickCapture, errors)
  validateTransforms(pkg.saveTransforms, errors)
  validateObjectActionReferences(pkg.objectActions, errors)
  validateNavigationRegistry(pkg, errors)
  validateMergePolicy(pkg, errors)
  validateMenuActions(pkg, errors)
  if (errors.length > 0) {
    throw new Error(['Invalid Poutine rule package (KIND-2 kind facts live in schemas and rules; RULE-1 one rule, one source):', ...errors.map((error) => `- ${error}`)].join('\n'))
  }
}


export function buildGeneratedQuickCaptureTs(pkg) {
  return `// Generated by scripts/generate-rules.mjs from shared/poutine-rules/rules/quick-capture.yaml.
// Do not edit by hand.

export const quickCaptureRules = ${stableStringify(pkg.quickCapture)} as const

export type QuickCaptureRules = typeof quickCaptureRules
export type QuickCaptureObjectKind = keyof QuickCaptureRules['objectKinds']
export type QuickCaptureMode = keyof QuickCaptureRules['modes']
`
}

const swiftKeywords = new Set(['as', 'case', 'class', 'default', 'do', 'else', 'enum', 'extension', 'for', 'func', 'if', 'import', 'in', 'init', 'internal', 'is', 'let', 'nil', 'operator', 'private', 'protocol', 'public', 'repeat', 'return', 'self', 'static', 'struct', 'subscript', 'super', 'switch', 'throw', 'true', 'false', 'try', 'var', 'where', 'while'])

/** The format a kind's files carry (`allOf[].properties.format.const`). */
function kindFormat(pkg, kind) {
  const format = (pkg.objectSchemas[kind]?.allOf ?? []).map((part) => part?.properties?.format?.const).find((value) => typeof value === 'string')
  if (!format) throw new Error(`Object schema ${kind} has no format const.`)
  return format
}

/** The folder holding a kind's per-object asset folders: the kind assetDirectory, else
 *  `<vaultDirectory>/assets` for a hasAssets kind, else null (as objectAssetParentDir in TS). */
export function kindAssetDirectory(metadata) {
  if (metadata.assetDirectory) return metadata.assetDirectory
  return metadata.hasAssets ? `${metadata.vaultDirectory}/assets` : null
}

export function buildGeneratedCaptureRecordSchemasSwift(pkg) {
  const captureRecordKinds = Object.values(pkg.kindsJson.kinds).filter((entry) => entry.kindPolicy.capture?.swiftConstants).map((entry) => entry.kind)
  const kinds = captureRecordKinds.map((kind) => {
    const metadata = pkg.objectSchemas[kind]['x-poutine']
    const idPrefix = metadata.fields.find((field) => field.key === 'id')?.idPrefix
    if (!idPrefix) throw new Error(`Object schema ${kind} has no id idPrefix.`)
    const assetDirectory = kindAssetDirectory(metadata)
    const fields = metadata.fields.map((field) => {
      const name = swiftIdentifier(field.key)
      return `      public static let ${swiftKeywords.has(name) ? `\`${name}\`` : name} = ${swiftString(field.key)}`
    })
    return `  public enum ${kind[0].toUpperCase()}${kind.slice(1)} {
    public static let format = ${swiftString(kindFormat(pkg, kind))}
    public static let idPrefix = ${swiftString(idPrefix)}
    public static let vaultDirectory = ${swiftString(metadata.vaultDirectory)}
${assetDirectory ? `    /// Each object's assets live in \`<assetDirectory>/<id>/\`.\n    public static let assetDirectory = ${swiftString(assetDirectory)}\n` : ''}
    /// Every field key in the schema.
    public enum Field {
${fields.join('\n')}
    }
  }`
  })
  return `// Generated by scripts/generate-rules.mjs from kinds/*.kind.toml.
// Do not edit by hand - run \`npm run rules:generate\`.

/// What native capture needs to write ${captureRecordKinds.join(', ')} records, from their object
/// schemas (RULE-1): format, id prefix, folders and field keys. A renamed or removed field breaks
/// the capture build instead of writing a key the app no longer reads.
public enum CaptureRecordSchemas {
${kinds.join('\n\n')}
}
`
}

export function buildGeneratedQuickCaptureSwift(pkg) {
  const rules = pkg.quickCapture
  const objectKinds = Object.entries(rules.objectKinds ?? {}).map(([id, kind]) => {
    return `    .${swiftEnumCase(id)}: QuickCaptureObjectDescriptor(label: ${swiftString(kind.label)}, idPrefix: ${swiftString(kind.idPrefix)}, vaultDirectory: ${swiftString(kind.vaultDirectory)}, fileExtension: ${swiftString(kind.fileExtension)}, format: ${swiftString(kind.format)}, displayField: ${swiftString(kind.displayField)}, titleFallbacks: ${swiftTitleFallbacks(kind.titleFallbacks)}, defaults: ${swiftDictionary(kind.defaults ?? {})})`
  }).join(',\n')
  const parsedFields = Object.entries(rules.parsedFields ?? {}).map(([id, config]) => {
    return `    ${swiftString(id)}: QuickCaptureParsedFieldRule(pattern: ${swiftString(config.pattern)}, caseInsensitive: ${Boolean(config.caseInsensitive)})`
  }).join(',\n')
  return `// Generated by scripts/generate-rules.mjs from shared/poutine-rules/rules/quick-capture.yaml.
// Do not edit by hand.

public enum QuickCaptureRules {
  public static let appGroupId = ${swiftString(rules.appGroupId)}

  /// What a voice/typed capture becomes unless the user picks otherwise.
  public static let defaultObjectKind: QuickCaptureObjectKind = .${swiftEnumCase(rules.defaultObjectKind)}

  public static let objectKinds: [QuickCaptureObjectKind: QuickCaptureObjectDescriptor] = [
${objectKinds}
  ]

  public static let parsedFields: [String: QuickCaptureParsedFieldRule] = [
${parsedFields}
  ]

  public static func objectDescriptor(for kind: QuickCaptureObjectKind) throws -> QuickCaptureObjectDescriptor {
    guard let descriptor = objectKinds[kind] else { throw QuickCaptureError.unknownObjectKind(kind.rawValue) }
    return descriptor
  }
}
`
}

export function buildGeneratedNavigationDoc(pkg) {
  const objects = Object.entries(pkg.navigationRegistry.objects ?? {})
    .map(([id, item]) => ({ id, ...item }))
    .sort((left, right) => left.navigation.sidebarOrder - right.navigation.sidebarOrder)
  const utilities = Object.entries(pkg.navigationRegistry.utilities ?? {})
    .map(([id, item]) => ({ id, ...item }))
    .sort((left, right) => left.navigation.sidebarOrder - right.navigation.sidebarOrder)

  return `# Generated Navigation Registry

Generated by scripts/generate-rules.mjs from \`shared/poutine-rules/rules/navigation-registry.yaml\`. Do not edit it by hand - run \`npm run rules:generate\`.

## Object Lists

| ID | Label | List Action | New Action | Command Order | Icon | Sidebar Order | Advanced |
| --- | --- | --- | --- | ---: | --- | ---: | --- |
${objects.map((item) => `| ${markdownCell(item.id)} | ${markdownCell(item.display.label)} | \`${item.navigation.listAction}\` | ${item.navigation.newAction ? `\`${item.navigation.newAction}\`` : ''} | ${item.navigation.commandOrder ?? ''} | \`${item.display.icon}\` | ${item.navigation.sidebarOrder} | ${item.navigation.advancedOnly ? 'yes' : 'no'} |`).join('\n')}

## Utilities

| ID | Label | Action | Icon | Sidebar Order | Advanced |
| --- | --- | --- | --- | ---: | --- |
${utilities.map((item) => `| ${markdownCell(item.id)} | ${markdownCell(item.display.label)} | \`${item.navigation.action}\` | \`${item.display.icon}\` | ${item.navigation.sidebarOrder} | ${item.navigation.advancedOnly ? 'yes' : 'no'} |`).join('\n')}
`
}

export function stableStringify(value) {
  return `${JSON.stringify(sortJson(value), null, 2)}`
}

function markdownCell(value) {
  return String(value ?? '').replaceAll('|', '\\|')
}

function validateObjectSchemas(pkg, errors) {
  for (const [kind, schema] of Object.entries(pkg.objectSchemas)) {
    const metadata = schema['x-poutine']
    if (!metadata) errors.push(`${kind} schema is missing x-poutine metadata`)
    if (metadata?.kind !== kind) errors.push(`${kind} schema metadata kind does not match filename`)
    if (!metadata?.tableName) errors.push(`${kind} schema is missing tableName`)
    if (!metadata?.vaultDirectory) errors.push(`${kind} schema is missing vaultDirectory`)
    if (metadata?.fileExtension !== 'md' && metadata?.fileExtension !== 'toml') errors.push(`${kind} schema is missing fileExtension md/toml metadata`)
    if (!metadata?.displayField) errors.push(`${kind} schema is missing displayField`)
    if (!Array.isArray(metadata?.fields)) errors.push(`${kind} schema metadata fields must be an array`)
    for (const field of metadata?.fields ?? []) {
      if (!field.key || !field.label || !field.type || !field.ui?.control || typeof field.ui.order !== 'number') {
        errors.push(`${kind}.${field.key ?? '<missing>'} has incomplete field metadata`)
      }
    }
  }
}

function validateRuleExpressions(value, errors, pathParts = [], scope = null) {
  if (typeof value === 'string' && looksLikePredicateKey(pathParts)) {
    validateExpression(value, pathParts.join('.'), errors, scope)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) validateRuleExpressions(child, errors, [...pathParts, key], scope)
}

function looksLikePredicateKey(pathParts) {
  const key = pathParts.at(-1)
  return key === 'when' || key === 'showWhen' || key === 'enableWhen' || pathParts.includes('filters') || key === 'pinnedFirst' || key === 'urgentFirst'
}

const noNames = new Set()

function schemaFieldKeys(pkg, kind) {
  return new Set((pkg.objectSchemas[kind]?.['x-poutine']?.fields ?? []).map((f) => f.key))
}

/** Each rule source is checked against the names its evaluator really passes in; null under a root means any name. */
function validateRuleScopes(pkg, errors) {
  const actionScope = { record: new Set(['id', 'filePath']), capabilities: new Set(['undoField', 'copyToNote', 'openRoutine', 'compare']), canDelete: noNames }
  validateRuleExpressions(pkg.objectActions.actions, errors, ['actions'], actionScope)
  const taskScope = { task: schemaFieldKeys(pkg, 'task'), today: noNames, currentUserId: noNames, context: null }
  validateRuleExpressions(pkg.taskList, errors, [], taskScope)
  for (const [kind, items] of Object.entries(pkg.saveTransforms.saveTransforms ?? {})) {
    const scope = { record: schemaFieldKeys(pkg, kind), context: null, today: noNames, currentUserId: noNames }
    validateRuleExpressions(items, errors, ['saveTransforms', kind], scope)
  }
  for (const [kind, preview] of Object.entries(pkg.previewMetadata.preview ?? {})) {
    const scope = { record: schemaFieldKeys(pkg, kind), capabilities: noNames, canDelete: noNames }
    validateRuleExpressions(preview.items, errors, ['preview', kind], scope)
  }
}

export function validateExpression(expression, label, errors = [], scope = null) {
  let identifiers
  try {
    identifiers = ruleExpressionIdentifiers(expression)
  } catch (error) {
    errors.push(`${label} is not a valid rule: ${error.message}: ${expression}`)
    return errors
  }
  if (!scope) return errors
  for (const identifier of identifiers) {
    const [root, ...rest] = identifier.split('.')
    if (!(root in scope)) { errors.push(`${label} reads unknown root ${root}: ${expression}`); continue }
    const allowed = scope[root]
    if (allowed && rest[0] !== undefined && !allowed.has(rest[0])) errors.push(`${label} reads ${root}.${rest[0]}, which isn't a known name: ${expression}`)
  }
  return errors
}

function validateTransforms(transforms, errors) {
  const allowedOperations = new Set(['id', 'when', 'set', 'clear', 'appendUnique'])
  for (const [kind, items] of Object.entries(transforms.saveTransforms ?? {})) {
    if (!Array.isArray(items)) {
      errors.push(`saveTransforms.${kind} must be an array`)
      continue
    }
    for (const item of items) {
      for (const key of Object.keys(item)) {
        if (!allowedOperations.has(key)) errors.push(`saveTransforms.${kind}.${item.id ?? '<missing>'} uses unsupported operation ${key}`)
      }
      if (!item.id || !item.when) errors.push(`saveTransforms.${kind} has a transform without id or when`)
    }
  }
}

// What each placement can render (ObjectDetailPanel, objectContextMenuModel, useDockList). A new id needs code there first.
const placementActions = {
  actionBar: new Set(['pin', 'archive', 'id', 'copyLink', 'undoField', 'snoozeTomorrow', 'history', 'chat', 'clone', 'raw', 'delete', 'copyToNote', 'openRoutine', 'compare']),
  contextMenu: new Set(['open', 'copyLink', 'done', 'urgent', 'pin', 'archive', 'snoozeTomorrow', 'chat', 'merge', 'delete', 'deleteSeries']),
  linkedMenu: new Set(['editInline', 'open', 'done', 'urgent', 'delete']),
  swipe: new Set(['pin', 'toggleDone', 'toggleUrgent', 'newTask', 'newNote']),
}

function validateObjectActionReferences(objectActions, errors) {
  const knownActions = new Set(Object.keys(objectActions.actions ?? {}))
  for (const [kind, config] of Object.entries(objectActions.objects ?? {})) {
    for (const placement of ['actionBar', 'contextMenu', 'linkedMenu', 'swipe']) {
      for (const actionId of config[placement] ?? []) {
        if (!knownActions.has(actionId)) errors.push(`objects.${kind}.${placement} references unknown action ${actionId}`)
        else if (!placementActions[placement].has(actionId)) errors.push(`${kind}.${placement} lists ${actionId}, which that placement can't draw`)
      }
    }
  }
}

function validateObjectPanels(pkg, errors) {
  const objectKinds = objectKindIds(pkg.kindsJson)
  const objectPanels = pkg.objectPanels
  const validKinds = new Set(objectKinds)
  for (const [kind, config] of Object.entries(objectPanels.objectPanels ?? {})) {
    if (!validKinds.has(kind)) errors.push(`objectPanels.${kind} is not a known object kind`)
    if (!Array.isArray(config.relatedSections)) {
      errors.push(`objectPanels.${kind}.relatedSections must be an array`)
      continue
    }
    for (const section of config.relatedSections) {
      if (!section.id || !section.title || !section.objectType) errors.push(`objectPanels.${kind}.relatedSections has an incomplete section`)
      if (!validKinds.has(section.objectType)) errors.push(`objectPanels.${kind}.relatedSections.${section.id ?? '<missing>'} uses unknown objectType ${section.objectType}`)
    }
    if (config.chatContextExcerptKey !== undefined && (typeof config.chatContextExcerptKey !== 'string' || !/^[a-z][A-Za-z0-9]*Excerpt$/.test(config.chatContextExcerptKey))) {
      errors.push(`objectPanels.${kind}.chatContextExcerptKey must be a camelCase chat-context field ending in "Excerpt"`)
    }
    if (config.chatContextDefaults !== undefined) {
      if (typeof config.chatContextDefaults !== 'object' || Array.isArray(config.chatContextDefaults)) {
        errors.push(`objectPanels.${kind}.chatContextDefaults must be a record of strings`)
      } else {
        for (const [objectField, contextField] of Object.entries(config.chatContextDefaults)) {
          if (typeof objectField !== 'string' || typeof contextField !== 'string') {
            errors.push(`objectPanels.${kind}.chatContextDefaults entries must be string -> string`)
          }
        }
      }
    }
  }
  for (const kind of objectKinds) {
    if (!objectPanels.objectPanels?.[kind]) errors.push(`objectPanels.${kind} is missing`)
  }
}

function validateNavigationRegistry(pkg, errors) {
  const navigationRegistry = pkg.navigationRegistry
  const kindNames = new Set([...Object.keys(pkg.kindsJson?.kinds ?? {}), ...Object.keys(pkg.kindsJson?.records ?? {})])
  const knownNewAction = (action) => typeof action === 'string' && action.startsWith('new.') && kindNames.has(action.slice(4))
  const validUtilityActions = new Set([
    'utility.settings',
    'utility.docs',
    'utility.history',
    'utility.sync',
    'utility.lanSync',
    'utility.flashcards',
    'utility.learn',
    'utility.modelInfo',
    'utility.jobs',
    'utility.files',
    'utility.integrity',
    'utility.schema',
    'utility.sql',
    'eval.pairs',
    'eval.extractor',
    'eval.models',
    'toggle.alerts',
  ])
  const validUtilityViews = new Set([
    'activity',
    'docs',
    'eval',
    'flashcards',
    'history',
    'integrity',
    'jobs',
    'files',
    'lan-sync',
    'learn',
    'model-comparison',
    'model-info',
    'pairs',
    'schema',
    'settings',
    'sql',
    'sync',
  ])
  const validIcons = new Set([
    'activity',
    'bell',
    'bluetooth',
    'life-buoy',
    'book-text',
    'brain',
    'calendar-clock',
    'calendar-days',
    'file-text',
    'paperclip',
    'compare-sparkles',
    'compare-vs',
    'comparison-diamonds',
    'database',
    'eval-check',
    'eval-question',
    'folder-tree',
    'git-commit-vertical',
    'layers',
    'lightbulb',
    'repeat',
    'graduation-cap',
    'calendar-check',
    'package',
    'scroll-text',
    'file-chart-column',
    'network',
    'shield-check',
    'message-square',
    'none',
    'plus',
    'folder',
    'mic',
    'search',
    'settings',
    'square-pen',
    'task-status',
    'user',
    'table-properties',
    'wifi',
    'zap',
  ])
  const objectEntries = Object.entries(navigationRegistry.objects ?? {})
  for (const [id, item] of objectEntries) {
    if (!item.display?.label) errors.push(`navigation.objects.${id} is missing display.label`)
    if (!validIcons.has(item.display?.icon)) errors.push(`navigation.objects.${id} uses unknown icon ${item.display?.icon}`)
    if (item.display?.newIcon && !validIcons.has(item.display.newIcon)) errors.push(`navigation.objects.${id} uses unknown new icon ${item.display.newIcon}`)
    const listAction = item.navigation?.listAction
    if (listAction !== `navigate.${id}`) errors.push(`navigation.objects.${id} uses unknown list action ${listAction}`)
    const newAction = item.navigation?.newAction
    if (!['calendar', 'search'].includes(id) && !newAction) errors.push(`navigation.objects.${id} must define a newAction`)
    else if (newAction && !knownNewAction(newAction)) errors.push(`navigation.objects.${id} uses unknown new action ${newAction}`)
    if (typeof item.navigation?.sidebarOrder !== 'number') errors.push(`navigation.objects.${id} is missing numeric sidebarOrder`)
    if (item.navigation?.commandOrder !== undefined && typeof item.navigation.commandOrder !== 'number') errors.push(`navigation.objects.${id}.commandOrder must be a number`)
    if (item.navigation?.newCommandOrder !== undefined && typeof item.navigation.newCommandOrder !== 'number') errors.push(`navigation.objects.${id}.newCommandOrder must be a number`)
  }
  for (const [id, item] of Object.entries(navigationRegistry.utilities ?? {})) {
    if (!item.display?.label) errors.push(`navigation.utilities.${id} is missing display.label`)
    if (!validIcons.has(item.display?.icon)) errors.push(`navigation.utilities.${id} uses unknown icon ${item.display?.icon}`)
    if (!validUtilityActions.has(item.navigation?.action)) errors.push(`navigation.utilities.${id} uses unknown action ${item.navigation?.action}`)
    if (!item.navigation?.action?.startsWith('toggle.') && !validUtilityViews.has(item.navigation?.view)) errors.push(`navigation.utilities.${id} uses unknown view ${item.navigation?.view}`)
    if (typeof item.navigation?.sidebarOrder !== 'number') errors.push(`navigation.utilities.${id} is missing numeric sidebarOrder`)
  }
  const idsByOrder = new Map()
  for (const [group, entries] of [['objects', objectEntries], ['utilities', Object.entries(navigationRegistry.utilities ?? {})]]) {
    for (const [id, item] of entries) {
      const order = item.navigation?.sidebarOrder
      if (typeof order !== 'number') continue
      const ids = idsByOrder.get(order) ?? []
      ids.push(`navigation.${group}.${id}`)
      idsByOrder.set(order, ids)
    }
  }
  for (const [order, ids] of idsByOrder) {
    if (ids.length > 1) errors.push(`sidebarOrder ${order} is shared by ${ids.join(', ')}; every sidebar order must be unique`)
  }
}

const duplicatedQuickCaptureFacts = ['idPrefix', 'vaultDirectory', 'fileExtension', 'format', 'displayField']

/** Kind facts the object schema already states. quick-capture.yaml must not repeat them (RULE-1). */
function quickCaptureKindFactsFromSchema(pkg, kind) {
  const schema = pkg.objectSchemas[kind]
  const metadata = schema?.['x-poutine']
  if (!metadata) return null
  return {
    idPrefix: metadata.fields?.find((field) => field.key === 'id')?.idPrefix,
    vaultDirectory: metadata.vaultDirectory,
    fileExtension: metadata.fileExtension,
    format: (schema.allOf ?? []).map((part) => part?.properties?.format?.const).find((value) => typeof value === 'string'),
    displayField: metadata.displayField,
  }
}

/** Copies id prefix, folder, extension, format and display field from each object schema. */
export function applyQuickCaptureKindFacts(pkg) {
  for (const [kind, descriptor] of Object.entries(pkg.quickCapture?.objectKinds ?? {})) {
    const facts = quickCaptureKindFactsFromSchema(pkg, kind)
    if (!facts) continue
    for (const key of duplicatedQuickCaptureFacts) delete descriptor[key]
    Object.assign(descriptor, facts)
  }
}

export function validateQuickCapture(quickCapture, errors) {
  if (!quickCapture || typeof quickCapture !== 'object') {
    errors.push('quickCapture must be an object')
    return
  }
  if (quickCapture.version !== 1) errors.push('quickCapture.version must be 1')
  for (const key of ['appGroupId']) {
    if (typeof quickCapture[key] !== 'string' || quickCapture[key].length === 0) errors.push(`quickCapture.${key} must be a non-empty string`)
  }
  const requiredModes = new Set(['text', 'voice'])
  const modeIds = new Set(Object.keys(quickCapture.modes ?? {}))
  for (const id of requiredModes) if (!modeIds.has(id)) errors.push(`quickCapture.modes.${id} is missing`)
  for (const [id, mode] of Object.entries(quickCapture.modes ?? {})) {
    if (!requiredModes.has(id)) errors.push(`quickCapture.modes.${id} is not supported`)
    for (const key of ['label', 'systemImageName', 'inputSurface']) {
      if (typeof mode[key] !== 'string' || mode[key].length === 0) errors.push(`quickCapture.modes.${id}.${key} must be a non-empty string`)
    }
    if (typeof mode.requiresUserInput !== 'boolean') errors.push(`quickCapture.modes.${id}.requiresUserInput must be boolean`)
  }
  const requiredKinds = new Set(['note', 'task'])
  const kindIds = new Set(Object.keys(quickCapture.objectKinds ?? {}))
  for (const id of requiredKinds) if (!kindIds.has(id)) errors.push(`quickCapture.objectKinds.${id} is missing`)
  for (const [id, kind] of Object.entries(quickCapture.objectKinds ?? {})) {
    if (typeof kind.label !== 'string' || kind.label.length === 0) errors.push(`quickCapture.objectKinds.${id}.label must be a non-empty string`)
    for (const modeId of requiredModes) {
      if (typeof kind.titleFallbacks?.[modeId] !== 'string') errors.push(`quickCapture.objectKinds.${id}.titleFallbacks.${modeId} is missing`)
    }
  }
  if (!kindIds.has(quickCapture.defaultObjectKind)) errors.push('quickCapture.defaultObjectKind must name one of quickCapture.objectKinds')
  // The intents, controls and widgets are Swift App Intents (ios/App, ios/CaptureIntents); the
  // rule package no longer carries an unused action matrix.
  if ('actions' in quickCapture) errors.push('quickCapture.actions is not used; remove it')
}


// ─── Merge policy (kind TOML and settings/*.settings.toml) ───────────────────

/** The merge policy of the vault files that are not objects, from the settings table (settings/*.settings.toml). */
function vaultFilesFromSettingsTable() {
  const table = JSON.parse(fs.readFileSync(path.join(repoRoot, 'settings/settings.generated.json'), 'utf8'))
  return Object.fromEntries(Object.entries(table.files).map(([file, config]) => [file, {
    format: config.format,
    ...(config.primaryClock ? { primaryClock: config.primaryClock } : {}),
    fields: Object.fromEntries(config.keys.filter((key) => table.settings[key].merge).map((key) => [key, table.settings[key].merge])),
  }]))
}

/** Strategies a field may name; `fields` only as a `table` type default, `rows` only for an
 *  array-of-tables field the kind declares under `rows`. */
export const mergeStrategies = ['scalar', 'text', 'set', 'latest', 'earliest', 'rows', 'log']

/** Strategies a key of a non-object vault file (`files`) may name. */
export const fileMergeStrategies = ['scalar', 'earliest', 'latest', 'primary']

/** What the kind file's `merge` said. */
function mergeOverrides(raw) {
  // A kind added only on kindsJson has no kind file yet; don't throw before the other checks.
  if (!raw) return { fields: {}, rows: {}, clockGroups: {} }
  const out = { fields: {}, rows: {}, clockGroups: raw.merge?.clockGroups ?? {} }
  for (const field of raw.fields) {
    if (typeof field.merge === 'string') out.fields[field.key] = field.merge
    else if (field.merge?.rowKey) out.rows[field.key] = { key: field.merge.rowKey, fields: field.merge.fields ?? {}, removal: field.merge.removal, clockGroups: field.merge.clockGroups ?? {} }
    else for (const [key, strategy] of Object.entries(field.merge?.keys ?? {})) out.fields[`${field.key}.${key}`] = strategy
  }
  return out
}

function validateMergePolicy(pkg, errors) {
  if (!pkg.merge || typeof pkg.merge !== 'object') {
    errors.push('merge policy must be an object')
    return
  }
  const objectKinds = objectKindIds(pkg.kindsJson)
  const policy = { typeDefaults: mergeTypeDefaults, allKinds: mergeAllKinds, files: pkg.merge.files, kinds: Object.fromEntries(objectKinds.map((kind) => [kind, mergeOverrides(pkg.kindsRaw[kind])])) }
  const typeDefaults = policy.typeDefaults ?? {}
  for (const [type, strategy] of Object.entries(typeDefaults)) {
    if (!mergeStrategies.includes(strategy) && !(type === 'table' && strategy === 'fields')) {
      errors.push(`merge.typeDefaults.${type} uses unknown strategy ${strategy}`)
    }
  }
  const usedTypes = new Set()
  for (const kind of objectKinds) {
    for (const field of pkg.objectSchemas[kind]?.['x-poutine']?.fields ?? []) usedTypes.add(field.type)
  }
  for (const type of usedTypes) {
    if (!(type in typeDefaults)) errors.push(`merge.typeDefaults is missing field type ${type}`)
  }
  const checkStrategy = (label, strategy) => {
    if (!mergeStrategies.includes(strategy)) errors.push(`${label} uses unknown strategy ${strategy}`)
  }
  for (const [key, strategy] of Object.entries(policy.allKinds ?? {})) {
    checkStrategy(`merge.allKinds.${key}`, strategy)
    for (const kind of objectKinds) {
      if (!kindSchemaField(pkg, kind, key)) errors.push(`merge.allKinds.${key} is not a field of ${kind}`)
    }
  }
  for (const [kind, config] of Object.entries(policy.kinds ?? {})) {
    if (!objectKinds.includes(kind)) {
      errors.push(`merge.kinds.${kind} is not a known object kind`)
      continue
    }
    for (const key of Object.keys(config ?? {})) {
      if (key !== 'fields' && key !== 'clockGroups' && key !== 'rows') errors.push(`merge.kinds.${kind}.${key} is not supported (use fields, rows or clockGroups)`)
    }
    for (const [key, strategy] of Object.entries(config?.fields ?? {})) {
      checkStrategy(`merge.kinds.${kind}.fields.${key}`, strategy)
      if (strategy === 'rows') errors.push(`merge.kinds.${kind}.fields.${key}: declare a rows field under rows, not fields`)
      const [head, ...rest] = key.split('.')
      const field = kindSchemaField(pkg, kind, head)
      if (!field) errors.push(`merge.kinds.${kind}.fields.${key} is not a field of ${kind}`)
      else if (rest.length > 0 && (field.type !== 'table' || rest.length !== 1)) errors.push(`merge.kinds.${kind}.fields.${key} names a key inside ${head}, which is not a table field`)
      else if (rest.length === 0 && field.type === 'table') errors.push(`merge.kinds.${kind}.fields.${key} is a table: name its keys (${key}.<key>)`)
    }
    for (const [key, rows] of Object.entries(config?.rows ?? {})) {
      const label = `merge.kinds.${kind}.rows.${key}`
      const field = kindSchemaField(pkg, kind, key)
      if (!field) errors.push(`${label} is not a field of ${kind}`)
      else if (typeDefaults[field.type] !== 'rows') errors.push(`${label} is a ${field.type} field, whose type default is not rows`)
      if (typeof rows?.key !== 'string' || !rows.key) errors.push(`${label}.key must name the row field that identifies a row`)
      for (const [rowField, strategy] of Object.entries(rows?.fields ?? {})) {
        if (!['scalar', 'text', 'set', 'latest', 'earliest'].includes(strategy)) errors.push(`${label}.fields.${rowField} uses unknown strategy ${strategy}`)
      }
    }
    const grouped = new Set()
    for (const [name, group] of Object.entries(config?.clockGroups ?? {})) {
      const label = `merge.kinds.${kind}.clockGroups.${name}`
      if (!Array.isArray(group?.members) || group.members.length < 2) errors.push(`${label}.members must list at least two fields`)
      if (!group?.members?.includes(group?.clock)) errors.push(`${label}.clock must be one of its members`)
      for (const member of group?.members ?? []) {
        if (!kindSchemaField(pkg, kind, member)) errors.push(`${label} member ${member} is not a field of ${kind}`)
        if (grouped.has(member)) errors.push(`${label} member ${member} is already in another clock group`)
        grouped.add(member)
      }
      if (kindSchemaField(pkg, kind, group?.clock)?.type !== 'datetime') errors.push(`${label}.clock must be a datetime field`)
    }
  }
  for (const kind of objectKinds) {
    for (const field of pkg.objectSchemas[kind]?.['x-poutine']?.fields ?? []) {
      if (typeDefaults[field.type] === 'rows' && !policy.kinds?.[kind]?.rows?.[field.key]) {
        errors.push(`merge.kinds.${kind}.rows.${field.key} is missing: a ${field.type} field merges row by row and needs its row key`)
      }
    }
  }
  for (const [file, config] of Object.entries(policy.files ?? {})) {
    const label = `merge.files.${file}`
    if (config?.format !== 'yaml') errors.push(`${label}.format must be yaml`)
    if (config?.primaryClock !== undefined && typeof config.primaryClock !== 'string') errors.push(`${label}.primaryClock must be a key`)
    for (const [key, strategy] of Object.entries(config?.fields ?? {})) {
      if (!fileMergeStrategies.includes(strategy)) errors.push(`${label}.fields.${key} uses unknown strategy ${strategy}`)
    }
  }
}

function kindSchemaField(pkg, kind, key) {
  return (pkg.objectSchemas[kind]?.['x-poutine']?.fields ?? []).find((field) => field.key === key)
}

/** The merge policy resolved per kind: every schema field's strategy (type default, then
 *  `allKinds`, then the kind's override), annotated table keys as `<table>.<key>`, the
 *  markdown body field and the clock groups. `fallback` is for a TOML file of no known kind
 *  (object-base fields only). Table fields themselves are left out: they merge key by key. */
export function buildMergePolicy(pkg) {
  const objectKinds = objectKindIds(pkg.kindsJson)
  const kinds = {}
  for (const kind of objectKinds) kinds[kind] = pkg.kindsJson.kinds[kind].merge
  const files = {}
  for (const [file, config] of Object.entries(pkg.merge.files ?? {})) {
    files[file] = { format: config.format, primaryClock: config.primaryClock ?? null, fields: sortJson(config.fields ?? {}) }
  }
  return { version: 1, kinds, fallback: pkg.kindsJson.mergeFallback, files: sortJson(files) }
}

export function buildGeneratedMergePolicyTs(pkg) {
  const policy = buildMergePolicy(pkg)
  return `// Generated by scripts/generate-rules.mjs from the kind TOML files and settings/*.settings.toml.
// Do not edit by hand - run \`npm run rules:generate\`.

/** How a field both sides changed differently is merged (the kind TOML, field \`merge\`, and settings/*.settings.toml for a vault file). */
export type MergeStrategy = ${mergeStrategies.map((strategy) => `'${strategy}'`).join(' | ')}

export type MergeClockGroup = { readonly name: string; readonly clock: string; readonly members: readonly string[] }

/** An array-of-tables field merged row by row: rows match by \`key\`; \`fields\` are the row fields' strategies;
 *  \`removalWins\`: a row removed on one side and edited on the other stays removed (else a conflict);
 *  \`clockGroups\`: row fields that move together, the later clock taking the group (the object rule). */
export type RowMergePolicy = {
  readonly key: string
  readonly fields: Readonly<Record<string, MergeStrategy>>
  readonly removalWins?: boolean
  readonly clockGroups?: readonly MergeClockGroup[]
}

export type KindMergePolicy = {
  /** The Markdown body's field (markdown kinds), merged like any other field. */
  readonly bodyField: string | null
  /** Strategy per declared field (and \`<table>.<key>\` override); any other key is \`auto\`. */
  readonly fields: Readonly<Record<string, MergeStrategy>>
  /** Schema default of each \`scalar\` field: a side (or base) without the field holds this value. */
  readonly defaults: Readonly<Record<string, string | number | boolean>>
  readonly clockGroups: readonly MergeClockGroup[]
  /** Each \`rows\` field's row key and row field strategies. */
  readonly rows: Readonly<Record<string, RowMergePolicy>>
}

/** How a key of a non-object vault file both sides changed differently is merged. */
export type FileMergeStrategy = ${fileMergeStrategies.map((strategy) => `'${strategy}'`).join(' | ')}

/** A vault file that is not an object, merged by top-level key (settings/*.settings.toml). */
export type FileMergePolicy = {
  readonly format: 'yaml'
  /** The key whose earliest value makes a side the primary side (\`primary\` keys follow it). */
  readonly primaryClock: string | null
  readonly fields: Readonly<Record<string, FileMergeStrategy>>
}

export const mergePolicyVersion = ${JSON.stringify(policy.version)}

export const kindMergePolicies: Readonly<Record<string, KindMergePolicy>> = ${stableStringify(policy.kinds)}

/** A TOML object of no known kind: the object-base clocks only. */
export const fallbackMergePolicy: KindMergePolicy = ${stableStringify(policy.fallback)}

/** Vault files that are not objects, by vault-relative path. */
export const fileMergePolicies: Readonly<Record<string, FileMergePolicy>> = ${stableStringify(policy.files)}
`
}

function sortJson(value) {
  if (Array.isArray(value)) return value.map(sortJson)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).map((key) => [key, sortJson(value[key])]))
}

function swiftEnumCase(value) {
  return String(value).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
}

function swiftString(value) {
  return `"${String(value ?? '').replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function swiftTitleFallbacks(value) {
  return `[${Object.entries(value ?? {}).map(([key, fallback]) => `.${swiftEnumCase(key)}: ${swiftString(fallback)}`).join(', ')}]`
}

function swiftDictionary(value) {
  return `[${Object.entries(value ?? {}).map(([key, item]) => `${swiftString(key)}: ${swiftLiteral(item)}`).join(', ')}]`
}

function swiftLiteral(value) {
  if (typeof value === 'boolean') return `.bool(${value})`
  if (typeof value === 'number') return `.number(${value})`
  if (typeof value === 'string') return `.string(${swiftString(value)})`
  if (Array.isArray(value)) return `.array([${value.map(swiftLiteral).join(', ')}])`
  throw new Error(`Unsupported Swift literal in quick-capture rules: ${JSON.stringify(value)}`)
}

function swiftIdentifier(value) {
  if (!/^[a-z][A-Za-z0-9_]*$/.test(value)) throw new Error(`Not a Swift identifier: ${value}`)
  return value
}

// The menu-actions registry (M1; HUB4 shape): one module per surface, src/menu/<surface>.gen.ts.
export const generatedMenuSurfaceDir = path.join(repoRoot, 'src/menu')
const menuActionFields = new Set(['label', 'activeLabel', 'icon', 'activeIcon', 'group', 'command', 'platform', 'disabledReason'])
const menuActionPlatforms = new Set(['all', 'desktop', 'phone'])

export function validateMenuActions(pkg, errors) {
  const actions = pkg.menuActions?.actions ?? {}
  const objectActions = pkg.objectActions?.actions ?? {}
  for (const [id, action] of Object.entries(actions)) {
    if (objectActions[id]) errors.push(`menu-actions.yaml ${id}: also an object-actions.yaml id (one label per id: list it in a surface instead)`)
    if (typeof action?.label !== 'string' || !action.label.trim()) errors.push(`menu-actions.yaml ${id}: needs a label`)
    if (typeof action?.group !== 'string' || !action.group.trim()) errors.push(`menu-actions.yaml ${id}: needs a group`)
    if (!menuActionPlatforms.has(action?.platform)) errors.push(`menu-actions.yaml ${id}: platform must be all, desktop or phone`)
    for (const key of Object.keys(action ?? {})) if (!menuActionFields.has(key)) errors.push(`menu-actions.yaml ${id}: unknown field ${key}`)
  }
  for (const [surface, ids] of Object.entries(pkg.menuActions?.surfaces ?? {})) {
    if (!/^[a-z][A-Za-z]*$/.test(surface)) errors.push(`menu-actions.yaml surface ${surface}: a surface name is lowerCamel letters`)
    if (!Array.isArray(ids) || ids.length === 0) { errors.push(`menu-actions.yaml surface ${surface}: needs a list of ids`); continue }
    if (new Set(ids).size !== ids.length) errors.push(`menu-actions.yaml surface ${surface}: an id is listed twice`)
    for (const id of ids) if (!actions[id] && !objectActions[id]) errors.push(`menu-actions.yaml surface ${surface}: ${id} is not a menu-actions.yaml or object-actions.yaml id`)
  }
  validateShortcuts(pkg, errors)
  validateIosMenus(pkg, errors)
}

// The shortcuts registry (S1, item 80): every key once, by scope. The cross-scope checks (no two
// keys per scope, overrides name what they shadow, no system key taken) are the gate test
// src/menu/shortcutRegistry.test.ts; this validates the shape the generator needs.
export const shortcutScopes = ['app', 'global', 'menu', 'editor:note', 'editor:code', 'panel:browser', 'panel:flashcards', 'panel:chat', 'system', 'reserved', 'pointer']
// A pointer row's key is a click (Click, or MiddleClick with no modifiers); only a pointer row has one.
const pointerKeys = new Set(['Click', 'MiddleClick'])
const shortcutFields = new Set(['keys', 'scope', 'overrides', 'owner', 'handler', 'whileModal', 'reason'])
const shortcutOwners = new Set(['role', 'os', 'services', 'developer'])
const acceleratorModifiers = new Set(['CommandOrControl', 'Command', 'Control', 'Alt', 'Shift'])

export function validateShortcuts(pkg, errors) {
  const shortcuts = pkg.menuActions?.shortcuts ?? {}
  for (const [id, entry] of Object.entries(shortcuts)) {
    const where = `menu-actions.yaml shortcuts ${id}`
    for (const key of Object.keys(entry ?? {})) if (!shortcutFields.has(key)) errors.push(`${where}: unknown field ${key}`)
    if (!shortcutScopes.includes(entry?.scope)) errors.push(`${where}: scope must be one of ${shortcutScopes.join(', ')}`)
    if (!Array.isArray(entry?.keys) || entry.keys.length === 0) { errors.push(`${where}: needs keys`); continue }
    if (new Set(entry.keys).size !== entry.keys.length) errors.push(`${where}: a key is listed twice`)
    for (const accelerator of entry.keys) {
      const parts = String(accelerator).split('+')
      const key = parts.length > 1 && accelerator.endsWith('+') ? '+' : parts.at(-1)
      if (!key || parts.slice(0, -1).some((part) => !acceleratorModifiers.has(part))) errors.push(`${where}: ${accelerator} is not an accelerator (modifiers ${[...acceleratorModifiers].join(', ')}, then one key)`)
      if ((entry.scope === 'pointer') !== pointerKeys.has(key)) errors.push(`${where}: ${accelerator}: a pointer row's key, and only a pointer row's, is Click or MiddleClick`)
      if (key === 'MiddleClick' && parts.length > 1) errors.push(`${where}: ${accelerator}: MiddleClick takes no modifiers`)
    }
    if ((entry.scope === 'system') !== Boolean(entry.owner)) errors.push(`${where}: owner is required on, and only on, a system key`)
    if (entry.owner && !shortcutOwners.has(entry.owner)) errors.push(`${where}: owner must be role, os, services or developer`)
    if (entry.whileModal && entry.scope !== 'system') errors.push(`${where}: whileModal is for system keys`)
    if (entry.handler && (entry.scope !== 'editor:note' || entry.handler !== 'editor')) errors.push(`${where}: handler is editor, on note editor keys only`)
    if ((entry.scope === 'reserved') !== Boolean(entry.reason)) errors.push(`${where}: a reserved key, and only one, says why (reason)`)
    for (const [target, reason] of Object.entries(entry.overrides ?? {})) {
      if (!shortcuts[target]) errors.push(`${where}: overrides ${target}, which is not a shortcut id`)
      if (typeof reason !== 'string' || !reason.trim()) errors.push(`${where}: overrides ${target} needs a reason`)
    }
  }
}

/** A scope family's generated module: the scopes it holds and the fields each row keeps. */
const shortcutModules = [
  { file: 'appShortcuts', name: 'appShortcuts', scopes: ['app', 'global', 'menu'], comment: 'The window keys: app commands (the window key path and the menu bar), global hotkeys and main-only menu items.' },
  { file: 'editorShortcuts', name: 'editorShortcuts', scopes: ['editor:note', 'editor:code'], comment: 'The note and code editors\' own keys: they run ahead of the window key path.' },
  { file: 'panelShortcuts', name: 'panelShortcuts', scopes: ['panel:browser', 'panel:flashcards', 'panel:chat'], comment: 'A focused panel\'s own keys (browser panel, flashcard review, chat attachments).' },
  { file: 'systemShortcuts', name: 'systemShortcuts', scopes: ['system'], comment: 'Keys the system owns (menu roles, macOS, Services, developer builds): no app key takes them.' },
]

export function buildGeneratedShortcutOutputs(pkg) {
  const shortcuts = Object.entries(pkg.menuActions?.shortcuts ?? {})
  return shortcutModules.map((module) => {
    const rows = shortcuts.filter(([, entry]) => module.scopes.includes(entry.scope)).map(([id, entry]) => {
      const fields = { id, keys: entry.keys, scope: entry.scope }
      for (const key of ['handler', 'owner', 'whileModal']) if (entry[key] !== undefined) fields[key] = entry[key]
      return `  { ${Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(', ')} },`
    })
    const text = `// Generated by scripts/generate-rules.mjs from shared/poutine-rules/rules/menu-actions.yaml (shortcuts: ${module.scopes.join(', ')}).
// Do not edit by hand - run \`npm run rules:generate\`. ${module.comment}

import type { ShortcutDefinition } from './menuActionTypes'

export const ${module.name} = [
${rows.join('\n')}
] as const satisfies readonly ShortcutDefinition[]
`
    return [path.join(generatedMenuSurfaceDir, `${module.file}.gen.ts`), text]
  })
}

/** A surface's resolved actions: a menu-actions entry, or an object action with its own label and icon. */
export function menuSurfaceActions(pkg, surface) {
  const actions = pkg.menuActions.actions
  const objectActions = pkg.objectActions.actions
  return pkg.menuActions.surfaces[surface].map((id) => {
    const own = actions[id]
    // A row's shortcut hint is its command's key in the shortcuts registry (S1), or the click on the
    // action's own pointer row (an open placement's modifier-click): never a second copy.
    const pointer = pkg.menuActions.shortcuts?.[id]?.scope === 'pointer' ? pkg.menuActions.shortcuts[id].keys[0] : undefined
    const shortcut = own?.command ? pkg.menuActions.shortcuts?.[own.command]?.keys?.[0] : pointer
    if (own) return { id, ...own, ...(shortcut ? { shortcut } : {}) }
    const objectAction = objectActions[id]
    return { id, label: objectAction.label, icon: objectAction.icon, group: 'object', platform: 'all' }
  })
}

function menuSurfaceExportName(surface) {
  return `${surface}MenuActions`
}

export function buildGeneratedMenuSurfaceTs(pkg, surface) {
  const name = menuSurfaceExportName(surface)
  const typeName = `${surface[0].toUpperCase()}${surface.slice(1)}MenuActionId`
  const rows = menuSurfaceActions(pkg, surface).map((action) => {
    const fields = Object.entries(action).map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    return `  { ${fields.join(', ')} },`
  })
  return `// Generated by scripts/generate-rules.mjs from shared/poutine-rules/rules/menu-actions.yaml (surface \`${surface}\`).
// Do not edit by hand - run \`npm run rules:generate\`. The menu imports only this surface's module (HUB4).

import type { MenuActionDefinition } from './menuActionTypes'

export const ${name} = [
${rows.join('\n')}
] as const satisfies readonly MenuActionDefinition[]

export type ${typeName} = (typeof ${name})[number]['id']
`
}

export function buildGeneratedMenuSurfaceOutputs(pkg) {
  return Object.keys(pkg.menuActions.surfaces).map((surface) => [path.join(generatedMenuSurfaceDir, `${surface}.gen.ts`), buildGeneratedMenuSurfaceTs(pkg, surface)])
}

// The iPadOS menu bar and hardware key commands (SM14, KF15; item 80c): menus of app command ids whose
// first registry key is one character, written as ios/App/App/App/HardwareKeyCommands.generated.swift.
export const generatedIosKeyCommandsSwiftPath = path.join(repoRoot, 'ios/App/App/App/HardwareKeyCommands.generated.swift')
// The same chords for the iPad key-command XCUITest (HardwareKeyCommandsUITests), so the test cannot drift from the registry.
export const generatedIosKeyChordsUiTestSwiftPath = path.join(repoRoot, 'ios/App/App/AppUITests/HardwareKeyChords.generated.swift')
export const generatedIosMenusTsPath = path.join(generatedMenuSurfaceDir, 'iosMenus.gen.ts')
const iosModifierFlags = [['Control', '.control'], ['Alt', '.alternate'], ['Shift', '.shift'], ['CommandOrControl', '.command'], ['Command', '.command']]

/** An accelerator as a UIKeyCommand input and its modifier flags (swift names, in a fixed order). */
export function iosKeyInput(accelerator) {
  const parts = accelerator.split('+')
  const key = accelerator.endsWith('++') ? '+' : parts.at(-1)
  const flags = []
  for (const [name, flag] of iosModifierFlags) if (parts.slice(0, -1).includes(name) && !flags.includes(flag)) flags.push(flag)
  return { input: key.toLowerCase(), flags }
}

export function validateIosMenus(pkg, errors) {
  const shortcuts = pkg.menuActions?.shortcuts ?? {}
  const seen = new Set()
  for (const menu of pkg.menuActions?.iosMenus ?? []) {
    if (!menu.title || !Array.isArray(menu.items) || menu.items.length === 0) errors.push('menu-actions.yaml iosMenus: a menu needs a title and items')
    for (const item of menu.items ?? []) {
      const where = `menu-actions.yaml iosMenus ${menu.title} ${item.id}`
      const entry = shortcuts[item.id]
      if (!item.title) errors.push(`${where}: needs a title`)
      if (seen.has(item.id)) errors.push(`${where}: listed twice`)
      seen.add(item.id)
      if (entry?.scope !== 'app') errors.push(`${where}: must be an app scope shortcuts id`)
      else if (iosKeyInput(entry.keys[0]).input.length !== 1) errors.push(`${where}: first key ${entry.keys[0]} is not one character`)
    }
  }
  for (const [id, reason] of Object.entries(pkg.menuActions?.iosMenusExcluded ?? {})) {
    if (seen.has(id)) errors.push(`menu-actions.yaml iosMenusExcluded ${id}: is also in iosMenus`)
    if (!reason) errors.push(`menu-actions.yaml iosMenusExcluded ${id}: needs a reason`)
  }
}

export function buildGeneratedIosKeyCommandsSwift(pkg) {
  const shortcuts = pkg.menuActions.shortcuts
  const menus = (pkg.menuActions.iosMenus ?? []).map((menu) => {
    const rows = menu.items.map((item) => {
      const { input, flags } = iosKeyInput(shortcuts[item.id].keys[0])
      return `            HardwareKeyCommand(commandId: ${JSON.stringify(item.id)}, title: ${JSON.stringify(item.title)}, input: ${JSON.stringify(input)}, modifiers: [${flags.join(', ')}]),`
    })
    return `    HardwareKeyMenu(title: ${JSON.stringify(menu.title)}, commands: [\n${rows.join('\n')}\n    ]),`
  })
  return `// Generated by scripts/generate-rules.mjs from shared/poutine-rules/rules/menu-actions.yaml (iosMenus, shortcuts).
// Do not edit by hand - run \`npm run rules:generate\`. The iPadOS menu bar and the hardware keyboard commands (SM14, KF15).

import UIKit

/// A desktop app command id the hardware keyboard runs, with its key.
struct HardwareKeyCommand {
    let commandId: String
    let title: String
    let input: String
    let modifiers: UIKeyModifierFlags
}

/// One menu of the iPadOS menu bar.
struct HardwareKeyMenu {
    let title: String
    let commands: [HardwareKeyCommand]
}

let hardwareKeyMenus: [HardwareKeyMenu] = [
${menus.join('\n')}
]

let hardwareKeyCommands: [HardwareKeyCommand] = hardwareKeyMenus.flatMap { $0.commands }
`
}

const UI_TEST_MODIFIER_FLAGS = { '.command': '.command', '.shift': '.shift', '.alternate': '.option', '.control': '.control' }

export function buildGeneratedIosKeyChordsUiTestSwift(pkg) {
  const shortcuts = pkg.menuActions.shortcuts
  const rows = (pkg.menuActions.iosMenus ?? []).flatMap((menu) => menu.items.map((item) => {
    const { input, flags } = iosKeyInput(shortcuts[item.id].keys[0])
    const mapped = flags.map((flag) => UI_TEST_MODIFIER_FLAGS[flag] ?? flag)
    return `    HardwareKeyChord(commandId: ${JSON.stringify(item.id)}, input: ${JSON.stringify(input)}, modifiers: [${mapped.join(', ')}]),`
  }))
  return `// Generated by scripts/generate-rules.mjs from shared/poutine-rules/rules/menu-actions.yaml (iosMenus, shortcuts).
// Do not edit by hand - run \`npm run rules:generate\`. Every iPad key command the registry generates, for HardwareKeyCommandsUITests.

import XCTest

struct HardwareKeyChord {
    let commandId: String
    let input: String
    let modifiers: XCUIElement.KeyModifierFlags
}

let hardwareKeyChords: [HardwareKeyChord] = [
${rows.join('\n')}
]
`
}

/** The same menus for the page: the ids the iOS bridge accepts as key commands (src/platform/iosKeyCommands.ts). */
export function buildGeneratedIosMenusTs(pkg) {
  const menus = (pkg.menuActions.iosMenus ?? []).map((menu) => `  { title: ${JSON.stringify(menu.title)}, items: [${menu.items.map((item) => `{ id: ${JSON.stringify(item.id)}, title: ${JSON.stringify(item.title)} }`).join(', ')}] },`)
  return `// Generated by scripts/generate-rules.mjs from shared/poutine-rules/rules/menu-actions.yaml (iosMenus).
// Do not edit by hand - run \`npm run rules:generate\`. The iPadOS menu bar's menus; the Swift side is HardwareKeyCommands.generated.swift.

export const iosMenus = [
${menus.join('\n')}
] as const

/** Desktop menu commands with no iPadOS menu entry, and why (the parity guard reads this). */
export const iosMenusExcluded = ${JSON.stringify(pkg.menuActions.iosMenusExcluded ?? {}, null, 2)} as const
`
}
