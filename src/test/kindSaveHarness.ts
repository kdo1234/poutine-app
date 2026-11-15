import { defaultAppHooks } from '../app/kindHooks/kindDefaults'
import type { KindRecord } from '../app/kindHooks/kindSaveHooks'
import { routinePanelVaultBinding } from '../app/orchestrators/routinePanelVaults'
import type { ObjectKind } from '../domain/types'

/**
 * A kind's default `save` over a test context that names its records `<kind>Records`, as the kind's factory contexts do.
 * The context is read at each call, so a test may change it after this returns.
 */
export function defaultSaveOf<K extends ObjectKind>(kind: K, ctx: object): (record: KindRecord<K>) => unknown {
  const save = defaultAppHooks(kind).save as (record: KindRecord<K>, shell: unknown) => unknown
  return (record) => save(record, { ...ctx, records: { [kind]: (ctx as Record<string, unknown>)[`${kind}Records`] }, routinePanelVaultBinding })
}
