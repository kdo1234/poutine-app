import { describe, it } from 'vitest'
import { objectSchemas } from './objectSchemas'
import { normalObjectStorageConfigs } from './objectStorage'
import { generatedRuleDefinitions, generatedSidebarItems } from './poutineRules'
import { kindMergePolicies } from './mergePolicy.generated'
import { expectPerKindSnapshots } from '../test/perKindSnapshot'

/**
 * Kind-registry parity: the runtime values every kind descriptor
 * (`kinds/*.kind.toml`) renders into — the object schemas, the rules
 * (navigation, actions, panels, previews), storage configs and merge policy.
 * Read-model configs and the SQLite schema they derive are snapshotted beside
 * the read model (`src/services/readModel/kindRegistryParity.test.ts`). The snapshots (one file per kind, see
 * src/test/perKindSnapshot.ts) were recorded while the core
 * kinds were still hand-wired, before their registrations moved into
 * descriptors; it must not change unless a kind's behaviour is meant to change.
 */

/** JSON with `undefined` kept visible (a schema field's `ui.lineMode: undefined` is a real key). */
function visible(value: unknown) {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
    if (item === undefined) return '<undefined>'
    if (item instanceof RegExp) return `<regexp ${item.source} ${item.flags}>`
    return item
  })) as unknown
}

const snapshotsOf = (group: string, entries: Record<string, unknown>) => expectPerKindSnapshots(__dirname, 'kindRegistryParity', group, entries)

describe('kind registry parity', () => {
  it('keeps every kind object schema', async () => {
    await snapshotsOf('objectSchemas', visible(objectSchemas) as Record<string, unknown>)
  })

  it('keeps every kind storage config', async () => {
    await snapshotsOf('storageConfigs', visible(normalObjectStorageConfigs) as Record<string, unknown>)
  })

  it('keeps the kind rules (navigation, actions, panels, previews, sidebar)', async () => {
    const { objectActions, objectPanels, previewMetadata, navigationRegistry } = generatedRuleDefinitions
    await snapshotsOf('rules', visible({ objectActions, objectPanels, previewMetadata, navigationRegistry, sidebarItems: generatedSidebarItems }) as Record<string, unknown>)
  })

  it('keeps the field merge policy', async () => {
    await snapshotsOf('mergePolicy', visible(kindMergePolicies) as Record<string, unknown>)
  })
})
