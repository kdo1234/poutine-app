// Compile-only proofs that the helpers stay exact. Each @ts-expect-error fails the build if the error goes away.
import type { ObjectKind, PersonRecord, TaskRecord } from '../../../domain/types'
import { appHooks } from '../appHooks.generated'
import { uiHooks } from '../uiHooks.generated'
import { defaultAppHooks } from '../kindDefaults'
import { bindAppHooks, boundHook, boundHookIfDeclared, kindHook } from '../kindHooks'
import type { CreateBase, CreateOptions } from '../kindCreators'
import type { KindSaveHooks } from '../kindSaveHooks'
import type { EditorStateArg, EditorStates, RecordForPanel } from '../../objectStateHelperDeps'
import type { DefaultHookContext, BoundHook, HookFn, HookName, HookSpec, KindActions, KindContext, KindRecord, KindsWith, LayerHooks, RowDockContext, SaveContext, ShellHookContext } from '../kindHooks'
import type { RecordActionsApi } from '../../contexts/RecordActionsContextTypes'
import type { DockListItemOverrides } from '../../types'
import type { ReadModelListRow } from '../../../services/readModel/types'
import type { RecordOrchestratorsFlatArgs, RegistryPorts } from '../../buildRecordOrchestrators'
import type { makeTaskOrchestrators, TaskOrchestratorContext } from '../../orchestrators/taskOrchestrators'
import type { TaskDeleteSeriesPorts } from '../task.app'
import { routinePanelVaultBinding } from '../../orchestrators/routinePanelVaults'
import type { PersonOrchestratorContext } from '../../orchestrators/personOrchestrators'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type IsAny<T> = 0 extends 1 & T ? true : false
type IsNever<T> = [T] extends [never] ? true : false
const yes = <T extends true>(): T | void => undefined

declare const actions: KindActions
declare const shell: ShellHookContext
declare const task: TaskRecord
declare const person: PersonRecord
declare const anyKind: ObjectKind

// 1. The composition root: one line, no kind named.
export const bound: KindActions = bindAppHooks(appHooks, shell, defaultAppHooks)

// 2. The direct path is exact.
yes<Equal<KindActions['task']['mergeObjects'], (ids: readonly string[]) => Promise<void>>>()
yes<Equal<Parameters<KindActions['task']['cloneDraft']>, [record: TaskRecord]>>()
yes<Equal<IsAny<KindActions['task']['mergeObjects']>, false>>()
yes<Equal<IsAny<Parameters<KindActions['task']['cloneDraft']>[0]>, false>>()
void actions.task.cloneDraft(task)
// @ts-expect-error a person is not a task
void actions.task.cloneDraft(person)
// @ts-expect-error person does not declare clone
void actions.person.cloneDraft
// @ts-expect-error a plain kind has no hooks
void actions.learnday.mergeObjects
// @ts-expect-error the context is already bound
void actions.task.mergeObjects([], {} as TaskOrchestratorContext)
yes<Equal<keyof KindActions['learnday'], 'createObject' | 'save'>>()
yes<Equal<KindsWith<'mergeObjects'>, 'note' | 'person' | 'task'>>()
yes<Equal<KindsWith<'cloneDraft'>, 'note' | 'task'>>()

// 3. Helper with a literal kind: same exact type as the direct path.
const taskClone = boundHook(actions, 'task', 'cloneDraft')
yes<Equal<typeof taskClone, BoundHook<'task', 'cloneDraft'>>>()
yes<Equal<IsAny<typeof taskClone>, false>>()
yes<Equal<Parameters<typeof taskClone>, [record: TaskRecord]>>()
void taskClone(task)
// @ts-expect-error the record is for another kind
void taskClone(person)
// @ts-expect-error person does not declare clone
boundHook(actions, 'person', 'cloneDraft')
// @ts-expect-error a plain kind has no hook at all
boundHook(actions, 'learnday', 'prepareSave')
// @ts-expect-error not a hook
boundHook(actions, 'task', 'mergeThings')

// 4. Raw hook, per layer. The registry's layer follows from the hook's name.
const rawTask = kindHook(appHooks, 'task', 'mergeObjects')
yes<Equal<Parameters<typeof rawTask>, [ids: readonly string[], ctx: KindContext<'task'>]>>()
yes<Equal<KindContext<'task'>, TaskOrchestratorContext & { deleteSeries: TaskDeleteSeriesPorts }>>()
// @ts-expect-error the person context is not the task context
void rawTask([], {} as PersonOrchestratorContext)

// 5. Shared code generic in the kind: no cast, no per-kind line, the record stays tied to the kind.
export function genericMerge<K extends KindsWith<'mergeObjects'>>(all: KindActions, kind: K, ids: string[]) {
  const merge = boundHook(all, kind, 'mergeObjects')
  // @ts-expect-error not any: a number is not the ids
  void merge(42)
  return merge(ids)
}
export function genericClone<K extends KindsWith<'cloneDraft'>>(all: KindActions, kind: K, record: KindRecord<K>) {
  // @ts-expect-error a concrete task is not a KindRecord<K>
  void boundHook(all, kind, 'cloneDraft')(task)
  return boundHook(all, kind, 'cloneDraft')(record)
}
export function genericRawClone<K extends KindsWith<'cloneDraft'>>(kind: K, record: KindRecord<K>, ctx: KindContext<K>) {
  return kindHook(appHooks, kind, 'cloneDraft')(record, ctx)
}
// Calls through the generic wrapper keep the tie.
void genericClone(actions, 'task', task)
// @ts-expect-error the record is for another kind
void genericClone(actions, 'task', person)
// @ts-expect-error person has no clone
void genericClone(actions, 'person', person)

// 6. A kind known only at run time (the overlay menu's mergeKind). Never widened to one merged function.
const maybeMerge = boundHookIfDeclared(actions, anyKind, 'mergeObjects')
yes<Equal<IsAny<typeof maybeMerge>, false>>()
void maybeMerge?.([]) // ids mean the same for every kind, so this is callable
const maybeClone = boundHookIfDeclared(actions, anyKind, 'cloneDraft')
// @ts-expect-error which kind? a task record alone cannot be passed
void maybeClone?.(task)
yes<Equal<IsNever<Parameters<NonNullable<typeof maybeClone>>[0]>, false>>()

// 7. A union kind through the helper gives a union of functions: no record passes unless it is every kind's.
declare const taskOrNote: 'task' | 'note'
declare const someNote: KindRecord<'note'>
const unionClone = boundHook(actions, taskOrNote, 'cloneDraft')
yes<Equal<typeof unionClone, BoundHook<'task', 'cloneDraft'> | BoundHook<'note', 'cloneDraft'>>>()
// @ts-expect-error could hand a note to task's hook
void unionClone(someNote)
// @ts-expect-error same for the raw hook
void kindHook(appHooks, taskOrNote, 'cloneDraft')(someNote, {} as KindContext<'note'>)
// The ids of a merge mean the same for every kind, so a union kind may merge.
void boundHook(actions, taskOrNote, 'mergeObjects')([])
// The remaining hole: a shared generic wrapper, called with a union, ties nothing (as ObjectKindRecordMap[K] does today).
void genericClone(actions, taskOrNote, someNote)

// 9. The real shell's argument bag satisfies the intersection, given the one forward it already has.
declare const flat: RecordOrchestratorsFlatArgs
declare const deleteSeries: TaskDeleteSeriesPorts
declare const registryPorts: RegistryPorts
declare const defaultsContext: DefaultHookContext
export const fromFlat = bindAppHooks(appHooks, { ...defaultsContext, ...flat, ...registryPorts, deleteSeries, routinePanelVaultBinding }, defaultAppHooks)
// @ts-expect-error the forward is missing, as it is from the flat bag today
bindAppHooks(appHooks, { ...defaultsContext, ...flat, ...registryPorts }, defaultAppHooks)

// 8. A hook's type is the module's own, exact.
yes<Equal<HookFn<'task', 'cloneDraft'>, (record: TaskRecord, ctx: TaskOrchestratorContext & { deleteSeries: TaskDeleteSeriesPorts }) => void | Promise<void>>>()

// R7: prepareSave's args, on a kind that hasn't declared it yet.
yes<Equal<Parameters<HookFn<'task', 'prepareSave'>>, [saved: TaskRecord, context: SaveContext<'task'>, ctx: KindContext<'task'>]>>()
yes<Equal<Parameters<BoundHook<'task', 'prepareSave'>>, [saved: TaskRecord, context: SaveContext<'task'>]>>()
// A plain kind can't supply a save hook it didn't declare.
// @ts-expect-error a plain kind did not declare prepareSave
export const plainSave: KindSaveHooks<'learnday', object> = { prepareSave: (saved: never) => saved }

// E4: a ui hook is reached through the ui registry; the app registry does not hold it.
yes<Equal<Parameters<HookFn<'note', 'rowDockItem'>>, [row: ReadModelListRow<'note'>, overrides: DockListItemOverrides, ctx: RowDockContext]>>()
export const noteRow = kindHook(uiHooks, 'note', 'rowDockItem')
yes<Equal<IsAny<typeof noteRow>, false>>()
// @ts-expect-error a ui hook on the app registry
void kindHook(appHooks, 'note', 'rowDockItem')
// @ts-expect-error study did not declare rowDockItem
export const studyRow: LayerHooks<'ui', 'study'> = { rowDockItem: (row: never) => row }

// E13: a kind with `[calendar]` must have the calendar hooks; study has none. The set is the hook, not a hand union.
yes<Equal<KindsWith<'calendarEntry'>, KindsWith<'calendarRowsById'>>>()
yes<Equal<KindsWith<'calendarEntry'>, KindsWith<'calendarOrder'>>>()
// @ts-expect-error paper declared calendarEntry, so a paper module without it is refused
export const paperNoEntry: LayerHooks<'ui', 'paper'> = { rowDockItem: (row: never) => row, editorState: (arg: never) => arg }
// @ts-expect-error study has no [calendar]
export const studyEntry: LayerHooks<'ui', 'study'> = { calendarEntry: () => null }

// E6: editor states are one map; person and project take an id, every other kind a record.
declare const states: EditorStates
declare const taskArgs: { readonly [K in ObjectKind]: (id: string) => EditorStateArg<K> }
yes<Equal<EditorStateArg<'person'>, string>>()
yes<Equal<EditorStateArg<'task'>, TaskRecord>>()
void states.person('person_1')
void states.task(task)
// @ts-expect-error a person state takes an id, not a record
void states.person(person)
// @ts-expect-error a task state takes a record, not an id
void states.task('task_1')
export function stateOf<K extends ObjectKind>(kind: K, id: string) { return states[kind](taskArgs[kind](id)) }

// E7: every kind's New takes { mode, display }; a kind's extras are typed, and a bare mode string is an error.
yes<Equal<CreateOptions<'team'>, CreateBase>>()
yes<Equal<Pick<CreateOptions<'task'>, 'dueDate' | 'display'>, { dueDate?: string; display?: string }>>()
void actions.task.createObject({ display: 'x', dueDate: 'd' })
void actions.team.createObject({ display: 'x', mode: 'same-group' })
// @ts-expect-error team has no due date
void actions.team.createObject({ dueDate: 'd' })
// @ts-expect-error a bare mode string is not an option
void actions.team.createObject('same-group')
export function createOf<K extends ObjectKind>(kind: K, options?: CreateOptions<K>) { return actions[kind].createObject(options) }

// E8: a panel's record is for a kind whose panel holds one; person and project take an id (panelArg).
declare const recordForPanel: RecordForPanel
yes<Equal<ReturnType<typeof recordForPanel<'task'>>, TaskRecord>>()
// @ts-expect-error a person panel holds an id, not a record
void recordForPanel('person', 'x')

// E9: crud takes each kind's real types.
declare const crud: RecordActionsApi['crud']
declare const team: KindRecord<'team'>
void crud.save('task', task)
void crud.save('person', 'person_1')
void crud.clone('task', task)
void crud.create('task', { dueDate: 'x' })
// A kind only known at run time takes the loose overload (autosave, useSchemaObjectPanel), so a literal kind's wrong arg is not a proof here.
void crud.save(anyKind, task)
// @ts-expect-error a team has no due date
void crud.create('team', { dueDate: 'x' })
// @ts-expect-error a team has no clone
void crud.clone('team', team)

// 7. No hook's args may be optional: `bindAppHooks` appends the context after them, so a missing optional would shift it into that slot.
type NoOptionalArgs = { [N in HookName]: HookSpec<ObjectKind>[N]['args'] extends Required<HookSpec<ObjectKind>[N]['args']> ? never : N }[HookName]
yes<Equal<NoOptionalArgs, never>>()

// E11: a kind's extras are typed from its factory, and only that kind has them.
type TaskFactory = ReturnType<typeof makeTaskOrchestrators>
yes<Equal<Parameters<KindActions['task']['taskCreateFromChecklist']>, Parameters<TaskFactory['taskCreateFromChecklist']>>>()
// @ts-expect-error team has no checklist extra
void actions.team.taskCreateFromChecklist
