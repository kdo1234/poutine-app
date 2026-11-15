import { CheckCircle, FileCode, ListX, Maximize2, Minimize2, Move, PanelLeftClose, PanelRightClose, PanelTopClose, X, type LucideIcon } from 'lucide-react'
import { EditActionIcon } from '../components/ActionIcons'
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { ActionMenuEntry } from '../components/ActionMenu'
import type { MenuActionDefinition } from './menuActionTypes'
import { menuRowShortcut } from '../app/keyboardMatch'
import { createActionRegistry, type ActionBinding, type ActionRegistry, type ActionTarget } from '../app/actions/actionRegistry'

/**
 * The menu-actions runtime (M1, C14b; HUB4 shape): only lookup(id) and handler binding. A surface
 * renders its generated module's ids (src/menu/<surface>.gen.ts) and gets each id's handler from the
 * feature that registered it, so no menu action is threaded through the app shell as a prop. The
 * labels, icons, groups and hints are the registry's (shared/poutine-rules/rules/menu-actions.yaml).
 */

/** How one action runs for one panel. Null from a provider: the action does not apply there (hidden). */
export type MenuActionBinding = ActionBinding

export type MenuActionTarget = { readonly id: string }

export type MenuActionProvider = (target: MenuActionTarget) => MenuActionBinding | null

export type MenuActionRegistry = {
  /** A feature registers its handler for an id; the returned function removes it. */
  register: (id: string, provider: MenuActionProvider) => () => void
  lookup: (id: string, target: MenuActionTarget) => MenuActionBinding | null
}

/** The menu registry is a view over the action runtime: each menu id is the runtime's `menu.<id>` action, a panel target. */
export function createMenuActionRegistry(actions: ActionRegistry = createActionRegistry()): MenuActionRegistry {
  const panelTarget = (target: MenuActionTarget): ActionTarget => ({ kind: 'panel', panelId: target.id })
  return {
    register: (id, provider) => actions.registerBinding(`menu.${id}`, (target) => (target.kind === 'panel' ? provider({ id: target.panelId }) : null)),
    lookup: (id, target) => actions.bindingFor(`menu.${id}`, panelTarget(target)),
  }
}

export const MenuActionRegistryContext = createContext<MenuActionRegistry | null>(null)

/** The app's registry; outside a provider (a panel rendered alone) an empty one, so every lookup is null. */
export function useMenuActionRegistry(): MenuActionRegistry {
  const registry = useContext(MenuActionRegistryContext)
  const [fallback] = useState(createMenuActionRegistry)
  return registry ?? fallback
}

/**
 * A feature's handlers, registered while the feature is mounted. Each provider is read at lookup
 * time through a ref, so a menu opened later sees the feature's current state.
 */
export function useRegisterMenuActions(registry: MenuActionRegistry, providers: Readonly<Record<string, MenuActionProvider>>) {
  const latest = useRef(providers)
  // Written while rendering on purpose: a menu rendered in the same pass reads the current providers before any effect runs (react-hooks/refs is a recorded Known gap).
  latest.current = providers
  // The set of ids (not each render's provider functions) decides when to re-register.
  const ids = Object.keys(providers).join(',')
  useLayoutEffect(() => {
    const removers = Object.keys(latest.current).map((id) => registry.register(id, (target) => latest.current[id]?.(target) ?? null))
    return () => {
      for (const remove of removers) remove()
    }
  }, [registry, ids])
}

const menuActionIcons: Readonly<Record<string, LucideIcon>> = {
  'check-circle': CheckCircle,
  'file-code': FileCode,
  'list-x': ListX,
  'maximize-2': Maximize2,
  'minimize-2': Minimize2,
  move: Move,
  'panel-left-close': PanelLeftClose,
  'panel-right-close': PanelRightClose,
  'panel-top-close': PanelTopClose,
  pencil: EditActionIcon,
  x: X,
}

/** A registry id's one label, from a surface's generated module (a component never spells it). */
export function menuActionLabel<const Defs extends readonly MenuActionDefinition[]>(definitions: Defs, id: Defs[number]['id']): string {
  const definition = definitions.find((candidate) => candidate.id === id)
  if (!definition) throw new Error(`menu action ${id} is not in this surface`)
  return definition.label
}

export const CurrentPanelIdContext = createContext<string | null>(null)

/** The vault the current workspace panel belongs to; null for a primary-vault panel (it carries no vault id). */
export const CurrentPanelVaultIdContext = createContext<string | null>(null)

export function useCurrentPanelVaultId(): string | null {
  return useContext(CurrentPanelVaultIdContext)
}

export function useCurrentPanelId(): string | null {
  return useContext(CurrentPanelIdContext)
}

export type MenuPlatform = 'desktop' | 'phone'

/**
 * A surface's menu rows: each registry id, in registry order, bound to its handler. A local binding
 * (the surface's own state, such as the tab group a close-to-the-right acts on) wins over a
 * registered one; an id with neither is left out.
 */
export function menuActionEntries(
  definitions: readonly MenuActionDefinition[],
  target: MenuActionTarget,
  options: { registry: MenuActionRegistry; platform: MenuPlatform; local?: Readonly<Record<string, MenuActionBinding | null | undefined>>; iconSize?: number },
): ActionMenuEntry[] {
  const size = options.iconSize ?? 14
  return definitions.flatMap((definition) => {
    if (definition.platform !== 'all' && definition.platform !== options.platform) return []
    const binding = options.local && definition.id in options.local ? options.local[definition.id] : options.registry.lookup(definition.id, target)
    if (!binding) return []
    const iconName = binding.active ? definition.activeIcon ?? definition.icon : definition.icon
    const Icon = iconName ? menuActionIcons[iconName] : undefined
    return [{
      id: definition.id,
      label: binding.active ? definition.activeLabel ?? definition.label : definition.label,
      icon: Icon ? <Icon size={size} {...(iconName === 'panel-left-close' || iconName === 'panel-right-close' ? { 'data-directional': true } : {})} /> : undefined,
      ...menuRowShortcut(definition.shortcut),
      group: definition.group,
      disabledReason: binding.disabledReason || undefined,
      onSelect: binding.run,
    }]
  })
}
