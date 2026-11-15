/**
 * Which Learn packs are installed (docs/learn/pack-contract.md §6): one `learnpack` object per pack in
 * the vault, read through the read model. The catalog of available packs ships with the app.
 */
import { useMemo } from 'react'
import { queryReadModelListRows } from '../../app/readModelListRows'
import type { ReadModelView } from '../../services/readModel/client/types'
import catalog from './learnPackCatalog.generated.json' with { type: 'json' }
import type { PackManifest } from '../domain/packTypes.ts'

export function learnpackIdFor(packId: string): string {
  return `learnpack_${packId.replace(/-/g, '')}`
}

/** Every pack this app ships, installed or not (small: manifests only). */
export function packCatalog(): PackManifest[] {
  return catalog
}

/** Installed pack ids, from the vault's `learnpack` objects. */
export function useInstalledPackIds(readModel: ReadModelView | null | undefined): Set<string> {
  return useMemo(() => {
    const rows = queryReadModelListRows(readModel, { kind: 'learnpack', filters: { archive: 'active' }, limit: 500 }).rows as Array<{ packId?: string }>
    return new Set(rows.map((row) => row.packId).filter((id): id is string => Boolean(id)))
  }, [readModel])
}
