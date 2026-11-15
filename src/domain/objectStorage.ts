import type { ObjectKind, RecordName } from './types'
import { kindFacts, kindNames } from './kindData'
import { slashPath } from './vaultPathIdentity'
import { trimLeadingAny } from './trailingTrim.ts'

export type NormalObjectStorageKind = ObjectKind

export type CanonicalIdPrefix = NormalObjectStorageKind | RecordName

export type NormalObjectStorageConfig = {
  kind: NormalObjectStorageKind
  directory: NormalObjectStorageKind
  idPrefix: NormalObjectStorageKind
  fileExtension: 'toml' | 'md'
  idPattern: RegExp
}

export type ChatStorageConfig = {
  kind: 'chat'
  directory: 'chat'
  idPrefix: 'chat'
  metadataExtension: 'json'
  messagesExtension: 'jsonl'
}

// Report slot ids carry the UTC markers T and Z (`YYYYMMDDTHHmmZ`). Other letters stay lowercase.
const canonicalObjectIdSuffix = '[a-z0-9TZ](?:[a-z0-9TZ_]*[a-z0-9TZ])?'

function kindStorageView(): { [K in NormalObjectStorageKind]: NormalObjectStorageConfig & { kind: K; directory: K; idPrefix: K } } {
  const configs = kindFacts as Record<ObjectKind, { storageConfig: Omit<NormalObjectStorageConfig, 'idPattern'> }>
  const out = {} as Record<ObjectKind, NormalObjectStorageConfig>
  for (const kind of kindNames) out[kind] = { ...configs[kind].storageConfig, idPattern: new RegExp(`^${kind}_${canonicalObjectIdSuffix}$`, 'u') }
  return out as { [K in NormalObjectStorageKind]: NormalObjectStorageConfig & { kind: K; directory: K; idPrefix: K } }
}

export const normalObjectStorageConfigs: { [K in NormalObjectStorageKind]: NormalObjectStorageConfig & { kind: K; directory: K; idPrefix: K } } = kindStorageView()

export const chatStorageConfig = {
  kind: 'chat',
  directory: 'chat',
  idPrefix: 'chat',
  metadataExtension: 'json',
  messagesExtension: 'jsonl',
} as const satisfies ChatStorageConfig

function objectStorageConfig<K extends NormalObjectStorageKind>(kind: K) {
  return normalObjectStorageConfigs[kind]
}

export function objectIdPrefixForKind(kind: NormalObjectStorageKind) {
  return objectStorageConfig(kind).idPrefix
}

/** A chat id: `chat_<yymmdd>_<hhmmss>_<4 base36>`; the random part keeps two devices' chats apart (W5). */
const chatIdSource = 'chat_\\d{6}_\\d{6}_[a-z0-9]{4}'
// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- a constant source.
const chatIdPattern = new RegExp(`^${chatIdSource}$`, 'u')
// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- a constant source.
const chatMetadataPathPattern = new RegExp(`(^|/)chat/${chatIdSource}\\.json$`, 'u')

/** True for a chat's metadata file (`chat/<chat id>.json`), relative or absolute, either slash. */
export function isChatMetadataFilePath(path: string) {
  return chatMetadataPathPattern.test(slashPath(path))
}

/** True only for an id exactly as written by Poutine (D9, VF11): a padded or upper-case id is
 *  refused, never trimmed or folded into another object's id. */
export function isConfiguredObjectId(id: string, prefix?: CanonicalIdPrefix) {
  if (prefix === 'chat') return chatIdPattern.test(id)
  if (prefix) return normalObjectStorageConfigs[prefix].idPattern.test(id)
  return Object.values(normalObjectStorageConfigs).some((config) => config.idPattern.test(id))
    || chatIdPattern.test(id)
}

/**
 * The vault-relative file of `kind`'s objects as `${directory}/<id>.${fileExtension}` (the
 * path `objectPathForId` builds), or null for a kind outside object storage (chats).
 */
function objectFilePathParts(kind: string): { directory: string; fileExtension: string } | null {
  const config = (normalObjectStorageConfigs as Readonly<Record<string, NormalObjectStorageConfig | undefined>>)[kind]
  return config ? { directory: config.directory, fileExtension: config.fileExtension } : null
}

/**
 * An object's vault-relative path from its kind and id (the path `objectPathForId` builds), or ''
 * for a kind outside object storage or an id that is not a valid id of that kind (Y14): a path
 * is never built from an unchecked id.
 */
export function objectRelativePath(kind: string, id: string) {
  const parts = objectFilePathParts(kind)
  if (!parts || !isConfiguredObjectId(id, kind as CanonicalIdPrefix)) return ''
  return `${parts.directory}/${id}.${parts.fileExtension}`
}

export function objectPathForId(kind: NormalObjectStorageKind, id: string) {
  const config = objectStorageConfig(kind)
  if (!isConfiguredObjectId(id, config.idPrefix)) {
    throw new Error(`Invalid ${kind} id for canonical path: ${id}`)
  }
  return `${config.directory}/${id}.${config.fileExtension}`
}

/** The kind directory and file stem of `path` when it is a file directly in a kind's directory with that kind's extension. */
function objectFileStem(path: string): { config: NormalObjectStorageConfig; stem: string } | null {
  const normalized = trimLeadingAny(slashPath(path), '/')
  for (const config of Object.values(normalObjectStorageConfigs)) {
    const suffix = `${config.directory}/`
    const index = normalized.lastIndexOf(suffix)
    if (index < 0 || (index > 0 && normalized[index - 1] !== '/')) continue
    const rest = normalized.slice(index + suffix.length)
    if (rest.includes('/')) continue
    const extension = `.${config.fileExtension}`
    if (!rest.endsWith(extension)) continue
    return { config, stem: rest.slice(0, -extension.length) }
  }
  return null
}

/**
 * The identity rule (SD2), the one place that says which vault file IS an object: a file
 * directly in a kind's directory named exactly `${id}.${fileExtension}`, where `id` is a
 * canonical id of that kind (`isConfiguredObjectId`). The loader, the device index writer
 * (vaultIndexFiles.ts) and, through the index bundle, the iOS index all ask this. A copy a
 * cloud provider or Finder made (`task_a 2.toml`, `task_a copy.toml`, `task_a (… conflicted
 * copy …).toml`) is not an object: `objectCopyFromPath` names its original.
 */
export function objectIdFromPath(path: string): { kind: NormalObjectStorageKind; id: string } | null {
  const file = objectFileStem(path)
  if (!file || !isConfiguredObjectId(file.stem, file.config.idPrefix)) return null
  return { kind: file.config.kind, id: file.stem }
}

/**
 * A copy of an object's file (SD2): a file in a kind's directory with its extension whose
 * name is a canonical id of that kind followed by a space or `(` and anything else, as iCloud
 * (`task_a 2.toml`), Dropbox (`task_a (… conflicted copy …).toml`) and Finder (`task_a
 * copy.toml`) name them. Returns the original's kind and id; null for an object's own file or
 * any other name. A copy is never loaded or indexed: it goes to the conflict inbox.
 */
export function objectCopyFromPath(path: string): { kind: NormalObjectStorageKind; id: string } | null {
  const file = objectFileStem(path)
  if (!file || isConfiguredObjectId(file.stem, file.config.idPrefix)) return null
  const original = new RegExp(`^(${file.config.idPrefix}_${canonicalObjectIdSuffix})[ (]`, 'u').exec(file.stem)?.[1]
  return original ? { kind: file.config.kind, id: original } : null
}

/** Names people give notes about a folder, never objects: `README.md`, `LICENSE.toml`, `CHANGELOG-old.md`. */
const objectFolderNoteStem = /^(readme|license|licence|changelog|contributing|authors)([ ._-].*)?$/iu

/**
 * A file in a kind's directory that is plainly not an object nor a copy of one (SD2): a note
 * about the folder (`README.md`) or a hidden file (`._task_a.toml`, the AppleDouble file a
 * network drive or zip writes beside each file). The loader skips it without an error; any
 * other misnamed file is still a load error.
 */
export function isObjectFolderNoteFile(path: string): boolean {
  const name = slashPath(path).split('/').pop() ?? ''
  return name.startsWith('.') || objectFolderNoteStem.test(name.replace(/\.[^.]*$/u, ''))
}

/** A file in a kind's directory, with its extension, that is neither an object's own file, a copy of
 *  one nor a note about the folder: the loaders report it instead of leaving it out of every list
 *  silently (`unnamedObjectFileMessage`; an Obsidian `---` note is refused as one, D11). */
export function isUnnamedObjectFile(path: string): boolean {
  return objectFileStem(path) !== null && objectIdFromPath(path) === null && objectCopyFromPath(path) === null && !isObjectFolderNoteFile(path)
}

/** A `.toml` or `.md` deeper than `<kind>/<file>` in a kind's folder, outside its assets: nothing loads it, so say so.
 *  `relativePath` is vault-relative. Asset folders are named `assets` (note/assets/<id>/, and assets/ at the top). */
export function isObjectFileInSubfolder(relativePath: string): boolean {
  const parts = trimLeadingAny(slashPath(relativePath), '/').split('/')
  if (parts.length < 3 || !Object.values(normalObjectStorageConfigs).some((config) => config.directory === parts[0])) return false
  if (parts.includes('assets') || parts.some((part) => part.startsWith('.'))) return false
  return /\.(toml|md)$/iu.test(parts.at(-1) ?? '')
}

/** Why a file in a subfolder of a kind's folder (`isObjectFileInSubfolder`) is not loaded. */
export function objectSubfolderFileMessage(relativePath: string): string {
  const parts = trimLeadingAny(slashPath(relativePath), '/').split('/')
  return `${parts.at(-1) ?? relativePath} is in a subfolder of ${parts[0]}/, so Poutine does not load it.`
}

/** Why an unnamed object file (`isUnnamedObjectFile`) is not loaded. */
export function unnamedObjectFileMessage(path: string): string {
  const name = slashPath(path).split('/').pop() ?? path
  return `${name} is not named by an object id, so Poutine does not load it.`
}

/** Why the object read from the file at `path` breaks the identity rule (its text holds another id), or null. */
export function objectFileIdentityError(path: string, objectId: string): string | null {
  const identity = objectIdFromPath(path)
  if (!identity || identity.id === objectId) return null
  return `This file is named ${identity.id} but holds ${objectId || 'no id'}. Poutine reads an object only from the file named by its id.`
}

export function configuredObjectReferencePattern() {
  const prefixes = [
    ...Object.values(normalObjectStorageConfigs).map((config) => config.idPrefix),
    chatStorageConfig.idPrefix,
  ].join('|')
  return new RegExp(`\\b((?:${prefixes})_[a-z0-9_]+|(?:date|day):\\d{4}-\\d{2}-\\d{2})\\b`, 'gu')
}

export function chatMetadataPath(chatId: string) {
  if (!isConfiguredObjectId(chatId, 'chat')) throw new Error(`Invalid chat id: ${chatId}`)
  return `${chatStorageConfig.directory}/${chatId}.${chatStorageConfig.metadataExtension}`
}

export function chatMessagesPathForId(chatId: string) {
  if (!isConfiguredObjectId(chatId, 'chat')) throw new Error(`Invalid chat id: ${chatId}`)
  return `${chatStorageConfig.directory}/${chatId}.${chatStorageConfig.messagesExtension}`
}

export function chatIdFromPath(path: string): string | null {
  const normalized = trimLeadingAny(slashPath(path), '/')
  const suffix = `${chatStorageConfig.directory}/`
  const index = normalized.lastIndexOf(suffix)
  if (index < 0) return null
  const rest = normalized.slice(index + suffix.length)
  if (rest.includes('/')) return null
  const match = rest.match(/^(.+)\.(?:json|jsonl)$/u)
  if (!match) return null
  const id = match[1] ?? ''
  return isConfiguredObjectId(id, 'chat') ? id : null
}
