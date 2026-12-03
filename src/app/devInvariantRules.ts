import { deepEqual } from '../domain/deepEqual'
import { objectSchemas } from '../domain/objectSchemas'
import { parseTomlDocument, splitTomlFrontmatter } from '../domain/objectYaml'
import type { ObjectKind } from '../domain/types'
import { scalarText } from '../domain/scalarText'
import { slashPath } from '../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * Pure rules shared by the renderer invariant monitors (src/app/devInvariants.ts) and the
 * Electron-main counterpart (electron/devInvariants.ts). See docs/testing-strategy.md,
 * "Invariant monitors".
 */

/** The kind of a vault object file `<root>/<kindDir>/<id>.toml|.md`, else null. */
const kindByDirectory = new Map<string, ObjectKind>(Object.values(objectSchemas).map((schema) => [schema.vaultDirectory, schema.kind]))

function withoutPrivatePrefix(path: string) {
  return path.startsWith('/private/') ? path.slice('/private'.length) : path
}

/** The kind of an object file `<root>/<kindDir>/<id>.toml|.md`, else null. */
export function objectFileKindForPath(root: string, path: string): ObjectKind | null {
  if (!root) return null
  const prefix = `${withoutPrivatePrefix(trimTrailingSlashes(slashPath(root)))}/`
  const normalized = withoutPrivatePrefix(slashPath(path))
  const relative = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized.replace(/^\/+/u, '')
  const parts = relative.split('/')
  const [directory, fileName] = parts
  if (parts.length !== 2 || directory === undefined || fileName === undefined || !/\.(toml|md)$/u.test(fileName)) return null
  return kindByDirectory.get(directory) ?? null
}

/** Fields every object carries whatever its content: identity and bookkeeping. */
const bookkeepingKeys = new Set(['id', 'format', 'kind', 'createdAt', 'updatedAt', 'schemaVersion', 'revision'])

function hasContent(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return false
  if (Array.isArray(value)) return value.some(hasContent)
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).some(hasContent)
  return true
}


export type ObjectTextSummary = {
  /** No field beyond bookkeeping differs from a freshly created object of its kind, and no body. */
  blank: boolean
  createdAt: string | null
  /** The text is not a readable object of its kind. */
  unreadable: boolean
}

/** Whether an object file's text holds anything a person wrote. */
export function summarizeObjectText(kind: ObjectKind, text: string): ObjectTextSummary {
  if (!text.trim()) return { blank: true, createdAt: null, unreadable: false }
  // The raw document, not the normalized object: a blank task (no name) does not even
  // normalize, and normalization fills defaults in.
  let parsed: Record<string, unknown>
  let body: string
  try {
    const frontmatter = splitTomlFrontmatter(text)
    parsed = parseTomlDocument(frontmatter ? frontmatter.frontmatter : text)
    body = frontmatter?.body ?? ''
  } catch {
    return { blank: false, createdAt: null, unreadable: true }
  }
  if (typeof parsed.format !== 'string') return { blank: false, createdAt: null, unreadable: true }
  const createdAt = parsed.createdAt === undefined || parsed.createdAt === null ? null : (parsed.createdAt instanceof Date ? parsed.createdAt.toISOString() : scalarText(parsed.createdAt))
  const defaults = new Map(objectSchemas[kind].fields.map((field) => [field.key, field.default]))
  const blank = !body.trim() && Object.entries(parsed).every(([key, value]) => bookkeepingKeys.has(key) || !hasContent(value) || deepEqual(value, defaults.get(key)))
  return { blank, createdAt, unreadable: false }
}

/**
 * Invariant 2 (the write boundary): a write must not replace an
 * object file that holds content with a blank object. Blank means an empty file, or an
 * object with nothing beyond a new object's defaults that is a different incarnation of
 * the object (its `createdAt` differs) — the restored-tab autosave that replaced three
 * notes on iOS. A person clearing an object they have open keeps its `createdAt` and is
 * not reported.
 */
export function blankOverwriteReason(kind: ObjectKind, previous: string | null, next: string): string | null {
  if (previous === null || previous === next) return null
  const before = summarizeObjectText(kind, previous)
  if (before.blank || before.unreadable) return null
  if (!next.trim()) return 'an existing object file was replaced with an empty file'
  const after = summarizeObjectText(kind, next)
  if (!after.blank) return null
  if (after.createdAt !== before.createdAt) {
    return `an existing ${kind} was replaced with a blank ${kind} (createdAt ${before.createdAt ?? 'none'} → ${after.createdAt ?? 'none'})`
  }
  return null
}
