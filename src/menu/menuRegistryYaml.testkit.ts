import { readFileSync } from 'node:fs'
import path from 'node:path'
import { load } from 'js-yaml'

type RegistryAction = { label: string; activeLabel?: string; command?: string }
/** One key of the shortcuts registry (S1), as the YAML spells it. */
export type RegistryShortcut = {
  keys: string[]
  scope: string
  overrides?: Record<string, string>
  owner?: 'role' | 'os' | 'services' | 'developer'
  handler?: 'editor'
  whileModal?: boolean
  reason?: string
}
type MenuActionsYaml = { actions: Record<string, RegistryAction>; surfaces: Record<string, string[]>; shortcuts: Record<string, RegistryShortcut> }
type ObjectActionsYaml = { actions: Record<string, { label: string }> }

// Vitest runs from the repo root (jsdom's import.meta.url is not a file URL).
const rulesDir = path.join(process.cwd(), 'shared/poutine-rules/rules')

/**
 * The menu-actions registry as the gate tests read it: the YAML at test time, never the runtime
 * modules (HUB4). An object action id takes its label from object-actions.yaml.
 */
export function menuRegistryYaml() {
  const menu = load(readFileSync(path.join(rulesDir, 'menu-actions.yaml'), 'utf8')) as MenuActionsYaml
  const objects = load(readFileSync(path.join(rulesDir, 'object-actions.yaml'), 'utf8')) as ObjectActionsYaml
  return {
    menu,
    objects,
    surfaceIds: (surface: string): string[] => menu.surfaces[surface] ?? [],
    /** The id's labels: its label and, for a stateful action, its active label. */
    labelsFor: (id: string): string[] => {
      const own = menu.actions[id]
      if (own) return [own.label, ...(own.activeLabel ? [own.activeLabel] : [])]
      return objects.actions[id] ? [objects.actions[id].label] : []
    },
    labelFor: (id: string): string | undefined => menu.actions[id]?.label ?? objects.actions[id]?.label,
  }
}

/** A rendered menu row's label, without its shortcut hint. */
export function menuItemLabel(item: Element): string {
  const label = item.querySelector('.menu-item-label')
  const hint = label?.querySelector('.menu-item-shortcut')?.textContent ?? ''
  const text = (label ?? item).textContent ?? ''
  return (hint && text.endsWith(hint) ? text.slice(0, -hint.length) : text).trim()
}
