import { objectSchemas } from '../../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../../domain/objectYaml'
import type { ObjectKind } from '../../domain/types'
import { plainErrorCause } from '../../domain/errorText/errorCore'
import { indexedVaultRoots } from './deviceIndexState'
import { vaultScopeIds, type ReadModelDb } from './vaultScope'
import { slashPath } from '../../domain/vaultPathIdentity'
import { trimTrailingSlashes } from '../../domain/trailingTrim'

/**
 * The integrity check's object-file validation (PF9), run where the index lives: the index
 * owner's reader lists the vault's object files, reads and parses each one, and returns only the
 * files that fail to parse. A window asks once (the `validateObjects` read-model operation)
 * instead of reading every file over its own IPC and parsing it on its main thread. The same
 * TypeScript runs in the desktop's index service readers and the iOS owner's reader contexts.
 */

/** The owner's vault files (the device index platform's `files`, structurally). */
export type ObjectValidationFiles = {
  list(root: string): string[]
  read(path: string, root: string): { text: string } | { missing: true } | { error: string }
}

/** One object file that does not parse: its vault-relative path, its kind and why. */
export type ObjectFileFinding = { path: string; kind: ObjectKind; message: string }

export type ObjectFileValidation =
  | { available: true; findings: ObjectFileFinding[] }
  | { available: false; reason: string }

const objectDirectoryToKind = new Map<string, ObjectKind>(
  Object.values(objectSchemas).map((schema) => [schema.vaultDirectory, schema.kind]),
)

/** The object kind a vault-relative path holds (`<kind directory>/<name>.<kind extension>`), or null. */
export function objectKindForVaultRelativePath(relativePath: string): ObjectKind | null {
  const [directory = '', fileName = ''] = relativePath.split('/')
  const kind = objectDirectoryToKind.get(directory)
  if (!kind) return null
  return fileName.endsWith(`.${objectSchemas[kind].fileExtension}`) ? kind : null
}

function relativeTo(root: string, path: string) {
  const base = `${trimTrailingSlashes(slashPath(root))}/`
  const normalized = slashPath(path)
  return normalized.startsWith(base) ? normalized.slice(base.length) : null
}

/** Every object file of `kinds` under `root` that cannot be read or parsed. */
export function validateObjectFiles(files: ObjectValidationFiles, root: string, kinds: readonly ObjectKind[]): ObjectFileFinding[] {
  const wanted = new Set(kinds)
  const findings: ObjectFileFinding[] = []
  for (const path of files.list(root)) {
    const relativePath = relativeTo(root, path)
    const kind = relativePath === null ? null : objectKindForVaultRelativePath(relativePath)
    if (!kind || !wanted.has(kind) || relativePath === null) continue
    const read = files.read(path, root)
    if ('missing' in read) continue
    try {
      if ('error' in read) throw new Error(read.error)
      parseWorkspaceObjectForKind(read.text, kind)
    } catch (error) {
      findings.push({ path: relativePath, kind, message: plainErrorCause(error) })
    }
  }
  return findings
}

/** The read-model operation's side: the one vault of the scope, validated from the root the index holds for it. */
export function validateScopeObjectFiles(db: ReadModelDb, kinds: readonly ObjectKind[], files: ObjectValidationFiles | undefined): ObjectFileValidation {
  if (!files) return { available: false, reason: 'This index owner cannot read vault files for validation.' }
  const vaultIds = vaultScopeIds(db.scope)
  if (vaultIds.length !== 1) return { available: false, reason: 'Object validation reads one vault at a time.' }
  const root = indexedVaultRoots(db.conn).find((vault) => vault.vaultId === vaultIds[0])?.root
  if (!root) return { available: false, reason: 'The vault index does not know this vault\'s folder yet.' }
  return { available: true, findings: validateObjectFiles(files, root, kinds) }
}
