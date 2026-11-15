import { objectSchemas } from './objectSchemas'
import type { ObjectKind } from './types'

/**
 * The folder that holds a kind's per-object asset folders, from its schema
 * (RULE-1: the Swift capture target reads the same kind `assetDirectory`):
 * the schema's `assetDirectory` (sources: `assets`), else `<vaultDirectory>/assets` for other
 * asset-bearing kinds (`hasAssets`, notes), else none.
 */
export function objectAssetParentDir(kind: ObjectKind): string | null {
  const schema = objectSchemas[kind]
  if (schema.assetDirectory) return schema.assetDirectory
  if (schema.hasAssets) return `${schema.vaultDirectory}/assets`
  return null
}

/**
 * Vault-relative asset directories that belong to one object (deleted with
 * it): `<objectAssetParentDir>/<id>`. An attachment's single binary lives in
 * its folder (`attachmentAssetRelativePath`, src/domain/attachmentCreation.ts).
 */
export function objectAssetRelativeDirs(kind: ObjectKind, id: string): string[] {
  const parent = objectAssetParentDir(kind)
  return parent ? [`${parent}/${id}`] : []
}
