import type { ObjectKind } from '../domain/types'
import { appHooks } from './kindHooks/appHooks.generated'
import { createKindObject, type KindActions, type LooseHooks } from './kindHooks/kindHooks'
import type { RecordActionsApi } from './contexts/RecordActionsContextTypes'
import type { ObjectDeleteOps } from './objectDeleteOps'

type LooseKindActions = Readonly<Record<string, ((...args: unknown[]) => unknown) | undefined>>

/** One kind's bound actions for a kind only known at run time, taking the arg the call's overloads checked. */
function actionsOf(actions: KindActions, kind: ObjectKind): LooseKindActions
function actionsOf(actions: Readonly<Record<string, unknown>>, kind: string): unknown {
  return actions[kind]
}

/** `crud.save`: the kind's bound `save`, which `bindAppHooks` tracks (STORE-4), so a flush waits for it. */
function saveOf(actions: KindActions): RecordActionsApi['crud']['save']
function saveOf(actions: Readonly<Record<string, unknown>>): unknown {
  return (kind: string, arg: unknown) => (actions[kind] as LooseKindActions).save?.(arg)
}

/** The kind's bound hook if its module declares it. `kindActions` may be the forwarders, which answer any name, so the registry decides. */
function declaredAction(actions: KindActions, kind: ObjectKind, name: string) {
  const declared: LooseHooks = appHooks
  return declared[kind]?.[name] ? actionsOf(actions, kind)[name] : undefined
}

export function makeCrud(actions: KindActions, deleteOps: Record<ObjectKind, ObjectDeleteOps>): RecordActionsApi['crud'] {
  return {
    create: (kind, options) => createKindObject(actions, kind, options),
    save: saveOf(actions),
    delete: (kind, arg, options) => {
      const own = declaredAction(actions, kind, 'removeObject')
      if (own) return own(arg, options)
      const ops = deleteOps[kind]
      const record = typeof arg === 'string' ? ops.find(arg) : arg
      return record ? ops.remove(record, options) : undefined
    },
    clone: (kind, record) => declaredAction(actions, kind, 'cloneDraft')?.(record),
  }
}
