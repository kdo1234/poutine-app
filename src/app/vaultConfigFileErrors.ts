import { officialTaskExtractorRelativePath, vaultSettingsRelativePath } from '../domain/vaultConfigPaths'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'

/** The two vault config files Settings › Vault edits (FR60). */
export type VaultConfigFile = 'settings' | 'extractor'

const relativePaths: Record<VaultConfigFile, string> = {
  settings: vaultSettingsRelativePath,
  extractor: officialTaskExtractorRelativePath,
}

type FileError = { path: string }

function isConfigFileError(error: FileError, file: VaultConfigFile) {
  return error.path === relativePaths[file] || error.path.endsWith(`/${relativePaths[file]}`)
}

/**
 * The load problem of a config file, if its load failed (FR60): Settings disables the fields it
 * holds and shows this message with Open file / Reload instead of letting them be edited.
 */
export function vaultConfigFileProblem<E extends FileError>(errors: readonly E[], file: VaultConfigFile): E | undefined {
  return errors.find((error) => isConfigFileError(error, file))
}

/** A load error of one of the two config files: Settings keeps it as the file's problem; any other load error is a notice only. */
export function isVaultConfigFileError(error: FileError): boolean {
  return isConfigFileError(error, 'settings') || isConfigFileError(error, 'extractor')
}

/** Settings › Vault "Reload" of a config file: the vault boot reads the config files again, without a reindex. */
export const vaultConfigReloadRequestedEvent = 'poutine:vault-config-reload-requested'

export function requestVaultConfigReload(vaultPath: string): void {
  dispatchTypedEvent(vaultConfigReloadRequestedEvent, window, { detail: { vaultPath } })
}
