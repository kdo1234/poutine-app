import type { VaultChangeEvent, VaultChangeSource } from './types'
import { slashPath } from './vaultPathIdentity'
import { trimTrailingAny, trimLeadingAny } from './trailingTrim.ts'

export function vaultChangeEvent<S extends VaultChangeSource>(
  root: string,
  relativePath: string,
  event: VaultChangeEvent['event'],
  source: S,
  extra: Omit<Partial<VaultChangeEvent>, 'root' | 'relativePath' | 'event' | 'source'> = {},
): VaultChangeEvent & { source: S } {
  const normalizedRoot = trimTrailingAny(root, '/')
  const normalizedRelativePath = trimLeadingAny(slashPath(relativePath), '/')
  return {
    root: normalizedRoot,
    relativePath: normalizedRelativePath,
    event,
    source,
    ...extra,
  }
}
