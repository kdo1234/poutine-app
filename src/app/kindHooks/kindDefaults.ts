// The app hooks every kind has unless its module declares its own (KIND-2). No kind is named here.
import type { ObjectKind } from '../../domain/types'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'
import { runKindSave, type KindSaveContext } from '../orchestrators/kindSave'
import { makeSchemaKindOrchestrators } from '../orchestrators/schemaKindOrchestrators'
import { appHooks } from './appHooks.generated'
import type { CreateOptions } from './kindCreators'
import type { DefaultAppHooks, DefaultHookContext, KindRecord, LooseHooks, ShellHookContext } from './kindHooks'
import type { KindSaveHooks, SaveHookName } from './kindSaveHooks'

/** A plain kind's factory context, from the shell. No per-kind line. */
function schemaKindContext<K extends ObjectKind>(kind: K, shell: DefaultHookContext) {
  return {
    workspaceReady: shell.workspaceReady,
    sessionVaultId: shell.sessionVaultId,
    records: shell.records[kind],
    draftField: shell.draftField,
    patchDrafts: shell.patchDrafts,
    saveObjectMutation: shell.saveObjectMutation,
    showAppError: shell.showAppError,
    openPanel: (id: string, mode?: Parameters<DefaultHookContext['openObjectKindPanel']>[2]) => shell.openObjectKindPanel(kind, id, mode),
  }
}

function defaultCreateObject<K extends ObjectKind>(kind: K) {
  return (options: CreateOptions<K> | undefined, shell: DefaultHookContext) => makeSchemaKindOrchestrators(kind, schemaKindContext(kind, shell)).createFromButton(options)
}

/** A kind's save context, from the shell. No per-kind line. */
function kindSaveContext<K extends ObjectKind>(kind: K, shell: DefaultHookContext): KindSaveContext<K> {
  return { workspaceReady: shell.workspaceReady, sessionVaultId: shell.sessionVaultId, records: shell.records[kind], draftField: shell.draftField, saveObjectMutation: shell.saveObjectMutation, showAppError: shell.showAppError }
}

/** The save hooks, by name: a kind's module lists them beside its other hooks. */
const saveHookNames: Readonly<Record<SaveHookName, true>> = {
  isValid: true, prepareSave: true, writeTarget: true, requestExtras: true, afterPersist: true,
  saveErrorEntry: true, blankRecord: true, saveRoute: true, companionWrites: true, refuseWrite: true,
}

/** A kind's save hooks out of its app module (none for a kind with no module). */
function saveHooksOf<K extends ObjectKind>(kind: K): KindSaveHooks<K, ShellHookContext> {
  const hooks: LooseHooks = appHooks
  return Object.fromEntries(Object.entries(hooks[kind] ?? {}).filter(([name]) => name in saveHookNames)) as KindSaveHooks<K, ShellHookContext>
}

function defaultSave<K extends ObjectKind>(kind: K) {
  return (record: KindRecord<K>, shell: ShellHookContext) => {
    const context = kindSaveContext(kind, shell)
    return runKindSave(assembleKindSaveSpec(kind, saveHooksOf(kind), shell, { records: context.records, draftField: context.draftField }), record, context)
  }
}

export const defaultAppHooks: DefaultAppHooks = (kind) => ({
  createObject: defaultCreateObject(kind),
  save: defaultSave(kind),
})
