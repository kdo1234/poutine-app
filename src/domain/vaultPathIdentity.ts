/**
 * Path-derived vault identity: pure helpers with no platform or settings
 * imports, so light bundles (the Capacitor platform API) can use them.
 * `src/services/vaultIdentityService.ts` owns durable vault identity; these
 * are its fallback until a vault is stamped with a durable vaultId.
 */

import { fnv1a32 } from './fnv1a.ts'
import { trimTrailingAny, trimLeadingAny } from './trailingTrim.ts'

/** 32-bit FNV-1a of `input`, base 36. */
export function stableHash(input: string) {
  return fnv1a32(input).toString(36)
}

/**
 * One key for a folder's path-derived id. Windows drive paths fold `\` and drive-letter
 * case (PORT-1); POSIX paths stay byte-identical, including case.
 */
function vaultPathIdentityKey(path: string) {
  const slashed = slashPath(path.trim())
  if (/^[a-zA-Z]:/u.test(slashed)) return `${slashed.charAt(0).toUpperCase()}:${slashed.slice(2)}`
  return slashed
}

/** Path-derived fallback id — used only until a vault is stamped with a durable vaultId. */
export function vaultIdForPath(path: string) {
  return `vault_${stableHash(vaultPathIdentityKey(path))}`
}

/** Fold Windows separators so later checks see `/` (PORT-1). */
export function slashPath(path: string) {
  return path.replace(/\\/gu, '/')
}

export function vaultNameFromPath(path: string) {
  const trimmed = trimTrailingAny(path.trim(), '/')
  return trimmed.split(/[\\/]/).filter(Boolean).at(-1) || 'Vault'
}

/**
 * The folder reuses the durable id of another folder that still carries it —
 * a copied vault (M2). Mounting it under that id would make two diverging
 * vaults one; the caller offers `newIdentityForCopy`.
 */
export class CopiedVaultError extends Error {
  readonly name = 'CopiedVaultError'
  readonly path: string
  readonly originalPath: string
  readonly vaultId: string

  constructor(path: string, originalPath: string, vaultId: string, mounted: boolean) {
    super(mounted
      ? `This vault is already mounted from another folder (${originalPath}). A copied vault needs its own identity before both can be mounted.`
      : `This folder is a copy of the vault at ${originalPath}. A copied vault needs its own identity before it can be mounted.`)
    this.path = path
    this.originalPath = originalPath
    this.vaultId = vaultId
  }
}

/**
 * `root/rel` with exactly one `/` between them (CH8): the root's trailing slashes and the
 * relative path's leading slashes fold away; an empty `rel` gives `root/`. The one place renderer
 * code joins a vault root and a vault-relative path by string.
 */
export function joinVaultPath(root: string, rel: string) {
  return `${trimTrailingAny(root, '/')}/${trimLeadingAny(rel, '/')}`
}

/**
 * Join `part` under `base` with that base's separators (PORT-1). A POSIX base stays
 * slash-separated; a Windows drive or backslash base stays backslash-separated.
 */
export function joinUnderPath(base: string, part: string): string {
  const windowsBase = base.includes('\\') || /^[A-Za-z]:/u.test(base)
  if (windowsBase) {
    const left = trimTrailingAny(base.split('/').join('\\'), '\\')
    const right = trimLeadingAny(part.split('/').join('\\'), '\\')
    return right ? `${left}\\${right}` : left
  }
  const left = trimTrailingAny(base, '/')
  const right = trimLeadingAny(part, '/')
  return right ? `${left}/${right}` : left
}

function windowsStylePath(path: string): boolean {
  return path.includes('\\') || /^[A-Za-z]:/u.test(path)
}

/** Fold `.` and `..` while keeping the separators `joinUnderPath` chose. */
function collapsePathDots(path: string): string {
  const windows = windowsStylePath(path)
  const sep = windows ? '\\' : '/'
  const drive = windows && /^[A-Za-z]:/u.test(path) ? path.slice(0, 2) : ''
  const rest = drive ? path.slice(2) : path
  const absolute = rest.startsWith(sep)
  const stack: string[] = []
  for (const part of rest.split(sep)) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (stack.length > 0) stack.pop()
      else if (!absolute) stack.push('..')
    } else stack.push(part)
  }
  const prefix = `${drive}${absolute ? sep : ''}`
  if (stack.length === 0) return absolute ? `${drive}${sep}` : prefix || '.'
  return `${prefix}${stack.join(sep)}`
}

/** `base/parts` with `..` folded, using `base`'s separators (PORT-1). */
export function resolveUnderPath(base: string, ...parts: string[]): string {
  let current = base
  for (const part of parts) current = joinUnderPath(current, part)
  return collapsePathDots(current)
}

/** The last non-empty segment of a `/` path (a trailing slash is ignored); the path itself when it has none. */
export function pathBaseName(path: string) {
  return path.split('/').filter(Boolean).at(-1) ?? path
}

/** The folder part of a `/` path: everything before its last `/`; empty when it has no `/` or only a leading one. */
export function pathParentDir(path: string) {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

/** Non-empty `/` segments. A trailing slash is dropped. `\` stays inside a segment until `slashPath`. */
export function pathSegments(path: string): string[] {
  return path.split('/').filter(Boolean)
}

/** True when a vault-relative path has a `..` segment, after `\` is folded to `/` (CH8). */
export function pathEscapesVault(path: string): boolean {
  return pathSegments(slashPath(path)).includes('..')
}

/**
 * Segments of `path` strictly inside `root` (CH8). Null when `path` is not under that folder.
 * An exact match is outside, so `/vault/note` is not a prefix of `/vault/notebook`.
 */
export function pathInside(path: string, root: string): string[] | null {
  const prefix = trimTrailingAny(root, '/')
  if (!prefix || !path.startsWith(`${prefix}/`)) return null
  return pathSegments(path.slice(prefix.length + 1))
}

/** `file://` for an absolute path. Each segment is encoded so `#` and `?` stay in the path (PORT-1). */
export function fileUrlForAbsolutePath(path: string): string {
  const encoded = path.split('/').map((segment) => encodeURIComponent(segment)).join('/')
  return `file://${encoded}`
}
