import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }
import type { ObjectKind } from './types'
import type { ObjectListKindConfigs, ObjectListSection, PoutineViewConfigs } from './kindTypes.generated'

// The kind groups the schema, storage and read-model modules view (kinds/kinds.generated.json, checked by
// `config:check`). It carries no types of theirs: each of those modules casts the group it reads to its own type,
// because a type import here would close an import cycle with the module that builds its constant from this one.
export const kindFacts = kindsJson.kinds
export const kindNames = Object.keys(kindFacts) as ObjectKind[]
/** Things stored in the vault that are not an object kind (kinds/*.record.toml): chat. */
export const recordFacts = kindsJson.records

export type KindFieldPolicy = { writer: 'user' | 'machine'; aiWritable: boolean; aiVisible: boolean; clearMatchingDraft?: boolean; whenUnarchived?: { from: string; to: string } }
export type KindChatPolicy = { chat?: { writable?: boolean; createFields?: readonly string[] }; sandbox?: { writable?: boolean; deletable?: boolean } }

type KindEntry = {
  pluralId: ObjectListSection
  labelSingular: string
  labelPlural: string
  emptyLabels: { emptyLabel: string; filteredEmptyLabel: string }
  listFilterDefaults: Record<string, unknown>
  list: unknown
  poutineView: unknown
  actions: { actionBar: readonly string[]; contextMenu: readonly string[]; linkedMenu: readonly string[]; swipe: readonly string[] }
  panel: Record<string, unknown>
  preview: readonly { id: string; when: string }[]
  navigation: { display: Record<string, unknown>; navigation: Record<string, unknown> }
  fieldPolicy: Record<string, KindFieldPolicy>
  kindPolicy: KindChatPolicy & { dragOut?: 'asset'; links?: { deleteBlockingFields?: readonly string[] }; saveTransforms?: readonly { id: string; when: string; set?: Record<string, unknown>; clear?: readonly string[]; appendUnique?: Record<string, unknown> }[] }
}
type RecordEntry = {
  navigation: KindEntry['navigation']
  actions: { contextMenu: readonly string[] }
  conflictLabels: Record<string, string>
}
const kindsFile = { kinds: kindFacts as Record<ObjectKind, KindEntry>, records: recordFacts as { chat: RecordEntry } }

/** The chat list's context menu, in order (kinds/chat.record.toml). */
export const chatContextMenuActions = (): readonly string[] => kindsFile.records.chat.actions.contextMenu
/** What a chat file's top-level field is called in a conflict (kinds/chat.record.toml). */
export const chatConflictLabels = (): Record<string, string> => kindsFile.records.chat.conflictLabels
/** The chat record's navigation registry entry, shaped like a kind's. */
export const kindRecordNavigation = (name: 'chat') => kindsFile.records[name].navigation

/** Each field's `writer`, `aiWritable` and `aiVisible`, defaults resolved by the generator. */
export function kindFieldPolicy(kind: ObjectKind): Readonly<Record<string, KindFieldPolicy>> {
  return kindsFile.kinds[kind].fieldPolicy
}

/** A machine field whose draft still clears once the saved record holds the same value. */
export function fieldClearsMatchingDraft(kind: ObjectKind, key: string): boolean {
  return kindFieldPolicy(kind)[key]?.clearMatchingDraft === true
}

export function kindChatPolicy(kind: ObjectKind): KindChatPolicy {
  return kindsFile.kinds[kind].kindPolicy
}

/** `[links] deleteBlockingFields`: the fields whose links block a delete; undefined means every field. */
export function kindDeleteBlockingFields(kind: ObjectKind): readonly string[] | undefined {
  return kindsFile.kinds[kind].kindPolicy.links?.deleteBlockingFields
}

/** `dragOut = "asset"`: dragging the object out of the app drags the file its object names, not its own file. */
export function kindDragsOutAsset(kind: string): boolean {
  return Object.entries(kindsFile.kinds).some(([name, entry]) => name === kind && entry.kindPolicy.dragOut === 'asset')
}

const presentKinds = <T>(read: (entry: KindEntry) => T | null) =>
  Object.fromEntries(kindNames.flatMap((kind) => { const value = read(kindsFile.kinds[kind]); return value === null ? [] : [[kind, value]] }))

// Overloads: the generated type is the promise, with no cast through unknown.
export function kindListConfigs(): ObjectListKindConfigs
export function kindListConfigs(): unknown { return presentKinds((entry) => entry.list) }
export function kindPoutineViewConfigs(): PoutineViewConfigs
export function kindPoutineViewConfigs(): unknown { return presentKinds((entry) => entry.poutineView) }
export function kindFilterDefaults(): Record<ObjectKind, Record<string, unknown>>
export function kindFilterDefaults(): unknown { return presentKinds((entry) => entry.listFilterDefaults) }
export function kindEmptyLabels(): Record<ObjectKind, KindEntry['emptyLabels']>
export function kindEmptyLabels(): unknown { return presentKinds((entry) => entry.emptyLabels) }
export const kindActions = () => presentKinds((entry) => entry.actions)
export const kindPanels = () => presentKinds((entry) => entry.panel)
export const kindSaveTransforms = () => presentKinds((entry) => entry.kindPolicy.saveTransforms ?? null)
/** A kind with no pills has no entry: readers treat absent and empty alike, and the snapshots hold no empty entry (source). */
export const kindPreviews = () => presentKinds((entry) => (entry.preview.length ? { items: entry.preview } : null))
export const kindNavigation = () => Object.fromEntries(kindNames.map((kind) => [kindsFile.kinds[kind].pluralId, kindsFile.kinds[kind].navigation]))
export const kindSections = () => kindNames.map((kind) => ({ kind, section: kindsFile.kinds[kind].pluralId, labelPlural: kindsFile.kinds[kind].labelPlural, ...kindsFile.kinds[kind].emptyLabels }))
