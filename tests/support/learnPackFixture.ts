import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { at as itemAt } from '../../src/test/at';

// Learn shows only installed packs; with none installed it shows the pack library
// (docs/learn/pack-contract.md §6). A pack is installed when the vault holds its `learnpack`
// object, so a spec that drives Learn past the library seeds this file into its vault.

type CatalogEntry = { id: string; version: string }

const catalogPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'learn', 'pack', 'learnPackCatalog.generated.json')

/** The bundled pack's `learnpack` object (id and version from the generated catalog), as a vault file. */
export function installedLearnPackFile(): { path: string; text: string } {
  const pack = itemAt(JSON.parse(readFileSync(catalogPath, 'utf8')) as CatalogEntry[], 0)
  // learnpackIdFor (src/learn/pack/installedPacks.ts).
  const id = `learnpack_${pack.id.replace(/-/g, '')}`
  const at = '2026-09-01T09:00:00.000Z'
  return {
    path: `learnpack/${id}.toml`,
    text: [
      'format = "poutine.learnpack.v1"', `id = "${id}"`, `createdAt = ${at}`, `updatedAt = ${at}`, 'pinned = false', 'archived = false',
      `packId = "${pack.id}"`, `version = "${pack.version}"`, `installedAt = ${at}`, '',
    ].join('\n'),
  }
}
