/**
 * Runtime poutine rules module — replaces the code-generated
 * src/domain/generated/poutineRules.generated.ts.
 *
 * YAML rule files are imported as raw strings and parsed with js-yaml at
 * module load time.  Expression strings in the rules are compiled to JS
 * functions once (also at load time) using the same CEL→JS translation that
 * the old code-generator applied.
 */

import { load as loadYaml } from 'js-yaml'
import { kindActions, kindNavigation, kindRecordNavigation, kindPanels, kindPreviews, kindSaveTransforms } from './kindData'
import { objectSchemas } from './objectSchemas'
import type { ObjectKind, SelectedObjectIds } from './types'
import { evaluateRuleExpression } from './ruleExpression'
import { taskListRules } from './taskListRules'

// ─── Raw YAML imports ────────────────────────────────────────────────────────

import objectActionsRaw from '../../shared/poutine-rules/rules/object-actions.yaml?raw'
import macCapabilitiesRaw from '../../shared/poutine-rules/rules/capabilities/mac.yaml?raw'
import windowsCapabilitiesRaw from '../../shared/poutine-rules/rules/capabilities/windows.yaml?raw'
import ipadCapabilitiesRaw from '../../shared/poutine-rules/rules/capabilities/ipad.yaml?raw'
import iphoneCapabilitiesRaw from '../../shared/poutine-rules/rules/capabilities/iphone.yaml?raw'
import linuxCapabilitiesRaw from '../../shared/poutine-rules/rules/capabilities/linux.yaml?raw'
import type { DeviceClass } from './deviceClass'
import { capabilityRow, composePlatformCapabilities } from './platformCapabilityRows'
import navigationRegistryRaw from '../../shared/poutine-rules/rules/navigation-registry.yaml?raw'

// ─── YAML parsing ────────────────────────────────────────────────────────────

const saveTransformsYaml = { saveTransforms: kindSaveTransforms() } as SaveTransformsYaml
const objectActionsYaml = { ...(loadYaml(objectActionsRaw) as Pick<ObjectActionsYaml, 'actions'>), objects: kindActions() } as ObjectActionsYaml
const objectPanelsYaml = { objectPanels: kindPanels() } as ObjectPanelsYaml
const previewMetadataYaml = { preview: kindPreviews() } as PreviewMetadataYaml
const platformCapabilitiesYaml = composePlatformCapabilities({
  mac: macCapabilitiesRaw,
  windows: windowsCapabilitiesRaw,
  linux: linuxCapabilitiesRaw,
  ipad: ipadCapabilitiesRaw,
  iphone: iphoneCapabilitiesRaw,
})
const navigationFile = loadYaml(navigationRegistryRaw) as NavigationFile
const navigationRegistryYaml: NavigationRegistryYaml = { ...navigationFile, objects: Object.fromEntries([['chats', kindRecordNavigation('chat')], ...Object.entries(kindNavigation()), ...Object.entries(navigationFile.objects ?? {})]) as NavigationRegistryYaml['objects'] }

// ─── Internal YAML types ─────────────────────────────────────────────────────

interface SaveTransformItem {
  id: string
  when: string
  set?: Record<string, string>
  clear?: string[]
  appendUnique?: Record<string, string>
}

interface SaveTransformsYaml {
  saveTransforms: Record<string, SaveTransformItem[]>
}

interface ObjectActionDef {
  label: string
  icon: string
  role?: string
  showWhen?: string
  enableWhen?: string
}

interface ObjectActionsYaml {
  actions: Record<string, ObjectActionDef>
  objects: Record<string, { actionBar: string[]; contextMenu: string[]; linkedMenu?: string[]; swipe?: string[] }>
}

interface RelatedSection {
  id: string
  title: string
  objectType: ObjectKind
  backlinks?: boolean
  action?: string
}

interface ObjectPanelsYaml {
  objectPanels: Record<string, { relatedSections: RelatedSection[]; chatContextDefaults?: Record<string, string>; chatContextExcerptKey?: string }>
}

interface PreviewItem {
  id: string
  when?: string
}

interface PreviewMetadataYaml {
  preview: Record<string, { items?: PreviewItem[] }>
}

/** `codingAgentSandbox` is the host's sandbox kind. `none` leaves the agent APIs off (iPhone and iPad). `unsandboxed` turns them on without an OS sandbox (Windows). `bubblewrap` is the Linux kind. */
type CodingAgentSandboxKind = 'seatbelt' | 'bubblewrap' | 'unsandboxed' | 'none'

export interface PlatformCapabilityRow {
  supportsMultiplePanelGroups: boolean
  canEditPaperInk: boolean
  speechCapture: boolean
  paperDrawing: boolean
  lanSync: boolean
  localInference: boolean
  secureKeyStorage: boolean
  quickCapture: boolean
  sync: boolean
  codingAgentSandbox: CodingAgentSandboxKind
  speechEngines: boolean
  mlx: boolean
  appleFoundationModels: boolean
  touchId: boolean
  shareExtension: boolean
  safariMailClipping: boolean
  sleepProxy: boolean
  fileVault: boolean
  canRunRoutines: boolean
  ollamaAppRestart: boolean
  safariExtensionInstall: boolean
  chromeOpensThroughMacApp: boolean
  finderPathShortcut: boolean
  protocolClientRegistration: boolean
  shareFolderConsumption: boolean
  dockOpenEvents: boolean
  activationPolicy: boolean
  dragOut: boolean
  noteExport: boolean
  browserClip: boolean
  captureSelectionToInbox: boolean
  setLanOpenAtLogin: boolean
  recognizeImageText: boolean
}

interface NavObjectItem {
  display: {
    label: string
    icon: string
    /** SF Symbol of the list section in native tab strips. */
    listSymbol?: string
    newIcon?: string
  }
  navigation: {
    listAction: string
    newAction?: string
    commandOrder?: number
    newCommandOrder?: number
    sidebarOrder: number
    showInSidebar: boolean
    advancedOnly: boolean
  }
}

interface NavUtilityItem {
  display: {
    label: string
    icon: string
    countKey?: string
  }
  navigation: {
    action: string
    view?: string
    sidebarOrder: number
    showInSidebar: boolean
    advancedOnly: boolean
  }
}

/** A sidebar menu row: an open placement of the menu-actions registry (`action`), or the row's own fields. */
export interface SidebarContextMenuRule {
  action?: string
  id?: string
  label?: string
  handler?: string
  enableWhen?: string
  mode?: string
}

/** navigation-registry.yaml as written: the kinds' and chat's entries come from kinds/, so `objects` may be absent. */
type NavigationFile = Omit<NavigationRegistryYaml, 'objects'> & { objects?: NavigationRegistryYaml['objects'] }

interface NavigationRegistryYaml {
  objects: Record<string, NavObjectItem>
  utilities: Record<string, NavUtilityItem>
  sidebarContextMenu: {
    objectList: {
      opened: SidebarContextMenuRule[]
      unopened: SidebarContextMenuRule[]
    }
    placement: SidebarContextMenuRule[]
  }
}

function makeTaskFilterFn(expr: string): (task: Record<string, unknown>, today: string) => boolean {
  return (task, today) => evaluateRuleExpression(expr, { task, today })
}

function makeContextPredicateFn(expr: string): (record: Record<string, unknown>, capabilities: Record<string, boolean>, canDelete: boolean) => boolean {
  return (record, capabilities, canDelete) => evaluateRuleExpression(expr, { record, capabilities, canDelete })
}

// ─── Pre-compile all filter/action/preview functions ─────────────────────────

const statusFilterFns = Object.fromEntries(
  Object.entries(taskListRules.filters.status).map(([id, expr]) => [id, makeTaskFilterFn(expr)]),
)

const priorityFilterFns = Object.fromEntries(
  Object.entries(taskListRules.filters.priority).map(([id, expr]) => [id, makeTaskFilterFn(expr)]),
)

const dueFilterFns = Object.fromEntries(
  Object.entries(taskListRules.filters.due).map(([id, expr]) => [id, makeTaskFilterFn(expr)]),
)

const modeFilterFns = Object.fromEntries(
  Object.entries(taskListRules.filters.mode).map(([id, expr]) => [id, makeTaskFilterFn(expr)]),
)

const taskListRuleFns = { status: statusFilterFns, priority: priorityFilterFns, due: dueFilterFns, mode: modeFilterFns }

interface CompiledSaveTransform {
  id: string
  whenFn: (next: Record<string, unknown>, context: GeneratedSaveTransformContext) => boolean
  set?: Record<string, string>
  clear?: string[]
  appendUnique?: Record<string, string>
}

function makeSaveWhenFn(expr: string) {
  return (next: Record<string, unknown>, context: GeneratedSaveTransformContext) => evaluateRuleExpression(expr, { record: next, context })
}

const compiledSaveTransforms: Record<string, CompiledSaveTransform[]> = Object.fromEntries(
  Object.entries(saveTransformsYaml.saveTransforms).map(([kind, transforms]) => [
    kind,
    transforms.map((t) => ({
      id: t.id,
      whenFn: makeSaveWhenFn(t.when),
      set: t.set,
      clear: t.clear,
      appendUnique: t.appendUnique,
    })),
  ]),
)

interface CompiledActionState {
  showFn: (record: Record<string, unknown>, capabilities: Record<string, boolean>, canDelete: boolean) => boolean
  enableFn: (record: Record<string, unknown>, capabilities: Record<string, boolean>, canDelete: boolean) => boolean
}

const compiledActionStates: Record<string, CompiledActionState> = Object.fromEntries(
  Object.entries(objectActionsYaml.actions).map(([id, action]) => [
    id,
    {
      showFn: makeContextPredicateFn(action.showWhen ?? 'true'),
      enableFn: makeContextPredicateFn(action.enableWhen ?? 'true'),
    },
  ]),
)

interface CompiledPreviewItem {
  id: string
  whenFn: (record: Record<string, unknown>, capabilities: Record<string, boolean>, canDelete: boolean) => boolean
}

const compiledPreviewItems: Record<string, CompiledPreviewItem[]> = Object.fromEntries(
  Object.entries(previewMetadataYaml.preview).map(([kind, config]) => [
    kind,
    (config.items ?? []).map((item) => ({
      id: item.id,
      whenFn: makeContextPredicateFn(item.when ?? 'true'),
    })),
  ]),
)

// ─── Public exports ───────────────────────────────────────────────────────────

/**
 * Object schemas re-exported from objectSchemas.ts, which reads them from
 * kinds/kinds.generated.json (the kind files are the one source).
 */
export const generatedObjectSchemas: typeof objectSchemas = objectSchemas

/** Creation defaults mapped from chat context fields to object fields, per kind. */
export const generatedCreationDefaults: ReadonlyMap<ObjectKind, Record<string, string>> = new Map(
  Object.entries(objectPanelsYaml.objectPanels ?? {}).map(([kind, panel]) => [
    kind as ObjectKind, (panel as Record<string, unknown>).chatContextDefaults as Record<string, string> ?? {},
  ] as const),
)

/**
 * Per kind, the chat-context field that carries a selection excerpt of its object (the
 * descriptor's `[panel] chatContextExcerptKey`, KIND-2); kinds without one are absent.
 */
export const generatedChatContextExcerptKeys: SelectedObjectIds =
  Object.fromEntries(
    Object.entries(objectPanelsYaml.objectPanels ?? {})
      .flatMap(([kind, panel]) => panel.chatContextExcerptKey ? [[kind, panel.chatContextExcerptKey]] : []),
  )

/**
 * All rule definitions, derived at runtime from the YAML source files.
 */
export const generatedRuleDefinitions = {
  taskList: taskListRules,
  saveTransforms: saveTransformsYaml.saveTransforms,
  objectActions: objectActionsYaml,
  objectPanels: objectPanelsYaml.objectPanels,
  previewMetadata: previewMetadataYaml.preview,
  platformCapabilities: platformCapabilitiesYaml.platforms,
  navigationRegistry: navigationRegistryYaml,
} as const

export const generatedNavigationRegistry = navigationRegistryYaml

export const generatedSidebarItems = [
  ...Object.entries(navigationRegistryYaml.objects).map(([id, item]) => ({
    id,
    kind: 'objectList' as const,
    label: item.display.label,
    iconName: item.display.icon,
    newIconName: item.display.newIcon,
    section: id,
    actionId: item.navigation.listAction,
    newActionId: item.navigation.newAction,
    commandOrder: item.navigation.commandOrder,
    newCommandOrder: item.navigation.newCommandOrder,
    advancedOnly: item.navigation.advancedOnly,
    sidebarOrder: item.navigation.sidebarOrder,
    showInSidebar: item.navigation.showInSidebar,
  })),
  ...Object.entries(navigationRegistryYaml.utilities)
    .filter(([, item]) => !item.navigation.action.startsWith('toggle.'))
    .map(([id, item]) => ({
      id,
      kind: item.navigation.action.startsWith('eval.') ? 'eval' as const : 'utility' as const,
      label: item.display.label,
      iconName: item.display.icon,
      countKey: item.display.countKey,
      utility: id,
      actionId: item.navigation.action,
      view: item.navigation.view,
      advancedOnly: item.navigation.advancedOnly,
      sidebarOrder: item.navigation.sidebarOrder,
      showInSidebar: item.navigation.showInSidebar,
    })),
  ...Object.entries(navigationRegistryYaml.utilities)
    .filter(([, item]) => item.navigation.action.startsWith('toggle.'))
    .map(([id, item]) => ({
      id,
      kind: 'toggle' as const,
      label: item.display.label,
      iconName: item.display.icon,
      utility: id,
      actionId: item.navigation.action,
      advancedOnly: item.navigation.advancedOnly,
      sidebarOrder: item.navigation.sidebarOrder,
      showInSidebar: item.navigation.showInSidebar,
    })),
].sort((a, b) => a.sidebarOrder - b.sidebarOrder)

export const generatedSidebarContextMenuRules = navigationRegistryYaml.sidebarContextMenu

// ─── Exported types ───────────────────────────────────────────────────────────

export type GeneratedTaskListFilters = {
  status: 'all' | 'notDone' | 'new' | 'open' | 'done' | 'skipped'
  priority: 'all' | 'urgent'
  due: 'all' | 'overdue' | 'today' | 'upcoming' | 'none'
}

export type GeneratedSaveTransformContext = {
  today: string
  currentUserId: string
}

export type GeneratedObjectActionContext = {
  record: {
    id?: string
    filePath?: string
    [key: string]: unknown
  }
  canDelete?: boolean
  capabilities?: Record<string, boolean>
}

// ─── Exported runtime functions ───────────────────────────────────────────────

/**
 * Does `task` pass the task-list.yaml rule `group.id` (e.g. due.overdue)?
 * The in-memory evaluator of the same rules the read-model list SQL compiles
 * (ruleSql.ts), for code that sorts tasks already in hand into groups. False
 * for an unknown rule.
 */
export function taskMatchesListRule(group: keyof typeof taskListRuleFns, id: string, task: object, today: string): boolean {
  const fn = taskListRuleFns[group][id]
  return fn ? fn(task as Record<string, unknown>, today) : false
}

export function applyGeneratedSaveTransforms(
  kind: string,
  record: Record<string, unknown>,
  context: GeneratedSaveTransformContext,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...record }
  const transforms = compiledSaveTransforms[kind] ?? []
  for (const transform of transforms) {
    if (!transform.whenFn(next, context)) continue
    if (transform.set) {
      for (const [key, value] of Object.entries(transform.set)) {
        next[key] = value === '$today' ? context.today : value === '$currentUserId' ? context.currentUserId : value
      }
    }
    if (transform.clear) {
      for (const key of transform.clear) delete next[key]
    }
    if (transform.appendUnique) {
      for (const [key, value] of Object.entries(transform.appendUnique)) {
        const appended = value === '$currentUserId' ? context.currentUserId : value
        const existing = Array.isArray(next[key]) ? (next[key] as unknown[]) : []
        next[key] = Array.from(new Set([...existing, appended].filter((item) => item !== '')))
      }
    }
  }
  return next
}

export function generatedObjectActionState(
  actionId: string,
  context: GeneratedObjectActionContext,
): { show: boolean; enabled: boolean } {
  const compiled = compiledActionStates[actionId]
  if (!compiled) return { show: false, enabled: false }
  const record = context.record
  const capabilities = context.capabilities ?? {}
  const canDelete = context.canDelete === true
  return {
    show: compiled.showFn(record, capabilities, canDelete),
    enabled: compiled.enableFn(record, capabilities, canDelete),
  }
}

function generatedPreviewItemIds(kind: string): string[] {
  return (compiledPreviewItems[kind] ?? []).map((item) => item.id)
}

export function generatedPreviewItems(kind: string, record: Record<string, unknown>): string[] {
  const items = compiledPreviewItems[kind] ?? []
  const capabilities = {} as Record<string, boolean>
  return items
    .filter((item) => item.whenFn(record, capabilities, false))
    .map((item) => item.id)
}

/**
 * A row pill whose id is in a kind's `[[preview]]` shows only when its `when` passes.
 * An id the file does not declare keeps the row's own renderer (KIND-2).
 */
export function previewMetadataAllows(kind: string, record: Record<string, unknown>, id: string): boolean {
  if (!generatedPreviewItemIds(kind).includes(id)) return true
  return generatedPreviewItems(kind, record).includes(id)
}

export function generatedPlatformCapabilities(platform: DeviceClass): PlatformCapabilityRow {
  return capabilityRow(platformCapabilitiesYaml.platforms, platform)
}
