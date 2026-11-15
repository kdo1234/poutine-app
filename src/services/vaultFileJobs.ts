import { contentRevision } from '../domain/contentRevision'
import { platformApi } from '../platform/platformApi'
import { forgetObjectBase } from './vaultObjectBaseRevisions'
import { readVaultTextIfPresent } from './vaultFileRead'
import { writeVaultTextIfUnchanged } from './vaultTextFileWrite'
import { attributionArgs, type VaultWriteAttribution } from './vaultWritePrecondition'

/**
 * The file operations behind the write coordinator's non-object jobs
 * (`writeVaultFile`, `moveVaultFile`, `deleteVaultFile`): binary assets, raw text
 * files and moves. Call them only through a coordinator job (STORE-9).
 */
export type VaultFileWriteOptions = VaultWriteAttribution & {
  /** Text writes only: the text the caller's edit started from (compare-before-write),
   *  or null for create-if-absent. Omitted: an unconditional write (assets). */
  expectedText?: string | null
}


export async function writeVaultFileNow(path: string, content: string | Uint8Array, options: VaultFileWriteOptions = {}) {
  const api = platformApi()
  if (typeof content !== 'string') {
    if (!api?.writeBinaryFile) throw new Error('Binary file writes are unavailable on this platform.')
    await api.writeBinaryFile(path, content, ...attributionArgs(options))
    return { path }
  }
  if (options.expectedText !== undefined) {
    // An editor opened on an absent file starts from '': it may create the file.
    const startedAbsent = options.expectedText === null || (options.expectedText === '' && await readVaultTextIfPresent(path) === null)
    const result = await writeVaultTextIfUnchanged(path, content, startedAbsent ? null : contentRevision(options.expectedText as string), options)
    if (!result.ok) throw new Error(`${path} changed on disk since it was opened; it was not overwritten. Reopen it and edit again.`)
  } else {
    if (!api?.writeFile) throw new Error('Vault API is unavailable.')
    await api.writeFile(path, content)
  }
  forgetObjectBase(path)
  return { path }
}

export async function moveVaultFileNow(fromPath: string, toPath: string) {
  const api = platformApi()
  if (!api?.moveFile) throw new Error('Moving files is unavailable on this platform.')
  await api.moveFile(fromPath, toPath)
  forgetObjectBase(fromPath)
  forgetObjectBase(toPath)
  return { fromPath, toPath }
}

export async function deleteVaultFileNow(path: string, attribution: VaultWriteAttribution = {}) {
  const api = platformApi()
  if (!api?.deleteFile) throw new Error('Deleting files is unavailable on this platform.')
  await api.deleteFile(path, ...attributionArgs(attribution))
  forgetObjectBase(path)
  return { path }
}
