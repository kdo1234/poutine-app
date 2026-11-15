import { tomlValueText } from './objectYaml'
import { parseSpecToml } from './tomlReader'
import { mergeTomlFieldMaps, mergeVaultFile, readVaultObjectFields, writeVaultObjectField, type ObjectFieldWriteRequest, type TomlFieldMapMergeRequest, type VaultFileMergeRequest } from './vaultFileMerge'
import { decodeJsonOrThrow, isBoolean, isOptional, isRecordAs, isShape, isString } from './jsonDecode'

/**
 * The JavaScriptCore entry of the one merge engine (SYNC-2): scripts/build-merge-bundle.mjs
 * bundles this file and its imports into PoutineMergeBundle.generated.swift, and PoutineGitCore
 * `MergeEngine` calls `globalThis.PoutineMerge`. Requests and results cross as JSON text; the
 * B1 resolution lookup crosses as a function. No Node or DOM API is reachable from here.
 */

type Resolver = VaultFileMergeRequest['resolve']

function readFields(json: string) {
  const request = decodeJsonOrThrow(json, isShape<{ path?: string; text: string; asToml?: boolean }>({ path: isOptional(isString), text: isString, asToml: isOptional(isBoolean) }))
  const fields = request.path ? readVaultObjectFields(request.path, request.text) : parseSpecToml(request.text)
  // `asToml`: each field as the TOML text the canonical writer writes for it.
  return request.asToml ? Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, tomlValueText(value)])) : fields
}

const poutineMerge = {
  version: 1,
  /** `VaultFileMergeRequest` (without `resolve`) → `VaultFileMergeResult`. */
  mergeVaultFileJson(json: string, resolve?: Resolver): string {
    return JSON.stringify(mergeVaultFile({ ...(decodeJsonOrThrow(json, isRecordAs<VaultFileMergeRequest>)), resolve: typeof resolve === 'function' ? resolve : undefined }))
  },
  /** `TomlFieldMapMergeRequest` (without `resolve`) → `{ merged, conflicts }`. */
  mergeFieldMapsJson(json: string, resolve?: Resolver): string {
    return JSON.stringify(mergeTomlFieldMaps({ ...(decodeJsonOrThrow(json, isRecordAs<TomlFieldMapMergeRequest>)), resolve: typeof resolve === 'function' ? resolve : undefined }))
  },
  /** `ObjectFieldWriteRequest` → `ObjectFieldWriteResult`: a resolved field applied to the
   *  object file (the conflict inbox's keep local / keep remote / edited value). */
  writeObjectFieldJson(json: string): string {
    return JSON.stringify(writeVaultObjectField(decodeJsonOrThrow(json, isRecordAs<ObjectFieldWriteRequest>)))
  },
  /** `{ path?, text, asToml? }` → the file's fields as the engine reads them (tests). */
  readFieldsJson(json: string): string {
    return JSON.stringify(readFields(json))
  },
}

;(globalThis as { PoutineMerge?: typeof poutineMerge }).PoutineMerge = poutineMerge
