import type { ObjectKind } from '../../domain/types'
import { reportUiPromiseFailure } from '../appNoticeStore'
import type { ShellActionId } from './shellActions'

/**
 * The action registry runtime (docs/design/action-registry.md, unit 1). One module owns each action id
 * (UI-2) and registers its handler; callers run an id with an explicit target (APP-2) instead of
 * receiving the function as a prop (APP-1). Platform-neutral (APP-3). A failure goes to the notify
 * owner once (UI-4). Consumers: the menu registry (unit 2) and the nav actions (unit 3); the shell's other bags move onto it.
 */

/** Every action id. An unknown id fails tsc. Units 3 to 7 add the ids they move. */
export type ActionId =
  | 'nav.open-list'
  | 'nav.open-object'
  | 'nav.new-object'
  | 'nav.open-utility'
  | 'nav.open-eval'
  | 'nav.open-browser'
  | 'nav.toggle-alerts'
  /** Panel lifecycle actions, each acting on the panel its target names (unit 4). */
  | 'panel.close'
  | 'panel.close-many'
  | 'panel.replace'
  | 'panel.focus'
  | 'panel.expand'
  /** Object actions, each acting on the object its target names (unit 5). */
  | 'object.open'
  | 'object.delete'
  | 'object.delete-now'
  | 'object.undo-delete'
  | 'object.task-done'
  | 'object.create'
  /** Chat actions, each naming the chat or note it acts on (unit 6). */
  | 'chat.open'
  | 'chat.open-message'
  | 'chat.note-selection-menu'
  | 'chat.open-with-context'
  | 'chat.create-tasks-from-suggestions'
  | 'chat.create-note-from-message'
  | 'chat.create-task-from-message'
  | 'chat.create-task-with-note-from-message'
  /** Vault actions, each acting on the window's own vault (unit 7). */
  | 'vault.choose'
  | 'vault.open-path'
  | 'vault.reload'
  | 'vault.reindex'
  | 'vault.give-primary-identity'
  /** Settings actions (unit 7). */
  | 'settings.refresh-ollama'
  | 'settings.reload-official-extractor'
  /** The shell chrome's actions: toggles, menus, extension installers, object opens and the delete set (AR-9). */
  | ShellActionId
  /** A menu row's action (the menu registry view): `menu.<registry id>` from shared/poutine-rules/rules/menu-actions.yaml. */
  | `menu.${string}`

/** What an action acts on: nothing, a panel (by its own id) or an object (by id and vault id). Never "the focused panel". */
export type ActionTarget = { readonly kind: 'none' } | { readonly kind: 'panel'; readonly panelId: string } | { readonly kind: 'object'; readonly objectId: string; readonly vaultId: string; readonly objectKind?: ObjectKind }

/** A handler returns this when the action does not apply to this target (not an error). */
export const actionNotApplicable = Symbol('action-not-applicable')

/** How a menu-style action runs for one target; `active` and `disabledReason` shape its row. */
export type ActionBinding = {
  run: () => void
  active?: boolean
  disabledReason?: string
}

/** What a handler may hand back to its caller beyond "it ran" (for example a delete's outcome). */
type ActionValue = { readonly value: unknown }

type ActionHandler = (target: ActionTarget, args?: unknown) => void | ActionValue | typeof actionNotApplicable | Promise<void | ActionValue | typeof actionNotApplicable>

type ActionOutcome =
  | { readonly status: 'ran'; readonly value?: unknown }
  | { readonly status: 'not-applicable' }
  | { readonly status: 'failed'; readonly error: unknown }

export type ActionRegistry = {
  /** Registers the one owner of `id`; returns its remover. A second live owner throws. */
  register: (id: ActionId, handler: ActionHandler) => () => void
  /** Registers the one owner of `id` as a binding provider (null: does not apply to the target). `run` runs the binding; `bindingFor` reads it for a row. */
  registerBinding: (id: ActionId, provider: (target: ActionTarget) => ActionBinding | null) => () => void
  bindingFor: (id: ActionId, target: ActionTarget) => ActionBinding | null
  /** Runs `id`. Never throws and never rejects: no owner or a handler that declines is `not-applicable`; a throw or rejection notifies once and is `failed`. */
  run: (id: ActionId, target: ActionTarget, args?: unknown) => Promise<ActionOutcome>
}

export function createActionRegistry(options: { notify?: (error: unknown) => void } = {}): ActionRegistry {
  const notify = options.notify ?? reportUiPromiseFailure
  const owners = new Map<ActionId, ActionHandler>()
  const providers = new Map<ActionId, (target: ActionTarget) => ActionBinding | null>()
  function register(id: ActionId, handler: ActionHandler) {
    if (owners.has(id)) throw new Error(`Action "${id}" already has an owner`)
    owners.set(id, handler)
    return () => {
      // Only the registration that made this remover may clear the id (a remount registers anew).
      if (owners.get(id) === handler) owners.delete(id)
    }
  }
  return {
    register,
    registerBinding(id, provider) {
      const removeHandler = register(id, (target) => {
        const binding = provider(target)
        if (!binding) return actionNotApplicable
        binding.run()
      })
      providers.set(id, provider)
      return () => {
        removeHandler()
        if (providers.get(id) === provider) providers.delete(id)
      }
    },
    bindingFor: (id, target) => providers.get(id)?.(target) ?? null,
    async run(id, target, args) {
      const handler = owners.get(id)
      if (!handler) return { status: 'not-applicable' }
      try {
        const result = await handler(target, args)
        if (result === actionNotApplicable) return { status: 'not-applicable' }
        return result ? { status: 'ran', value: result.value } : { status: 'ran' }
      } catch (error) {
        notify(error)
        return { status: 'failed', error }
      }
    },
  }
}
