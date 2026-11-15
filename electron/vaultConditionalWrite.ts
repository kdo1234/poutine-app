import { readFile } from 'node:fs/promises'
import { checkVaultWritePrecondition, type VaultConditionalWriteResult, type VaultWriteExpectedRevision } from '../src/services/vaultWritePrecondition'
import { errnoCode } from '../src/domain/errors'

/** A vault file's text, or null when it does not exist; any other read error throws (READ-2). */
export async function readVaultTextOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null
    throw error
  }
}

/** Compare-before-write check for `vault:writeFileIfUnchanged`. Must run inside the
 *  vault's serialized operation queue so nothing can write between the check and
 *  the write. `undefined` = unconditional write (plain `vault:writeFile`). */
export async function vaultWritePreconditionResult(path: string, expected: VaultWriteExpectedRevision | undefined): Promise<VaultConditionalWriteResult> {
  if (expected === undefined) return { ok: true }
  return checkVaultWritePrecondition(await readVaultTextOrNull(path), expected)
}
