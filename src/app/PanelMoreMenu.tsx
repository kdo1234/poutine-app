import { PhoneActionOverflow, PhoneOverflowItem } from '../components/ObjectDetailPanel'
import { menuActionEntries, useMenuActionRegistry } from '../menu/menuActionRegistryModel'
import { panelMenuActions } from '../menu/panel.gen'

/**
 * A panel's "..." menu beside its header (M1): the registry's panel surface (src/menu/panel.gen.ts),
 * each id bound by the feature that registered it (expand, rename, close).
 */
export function PanelMoreMenu({ panelId }: { panelId: string }) {
  const registry = useMenuActionRegistry()
  const entries = menuActionEntries(panelMenuActions, { id: panelId }, { registry, platform: 'desktop', iconSize: 16 })
  if (entries.length === 0) return null
  return (
    <PhoneActionOverflow menuClassName="panel-action-overflow-menu" persistKey={`panel-expand:${panelId}`}>
      {entries.map((entry) => (
        <PhoneOverflowItem
          key={entry.id}
          icon={entry.icon}
          label={entry.label}
          disabled={Boolean(entry.disabledReason)}
          tooltip={entry.disabledReason}
          actionId={entry.id}
          onClick={entry.onSelect}
        />
      ))}
    </PhoneActionOverflow>
  )
}
