import type { ReactNode } from 'react'
import { Hash, Pin } from 'lucide-react'
import { countLabelWithZero } from './listCounts'
import type { DockListMetaItem } from './dockListMeta'

export type { DockListMetaItem }

function countMetaItem(id: string, count: number, singular: string, icon: ReactNode, plural = `${singular}s`): DockListMetaItem {
  return { id, label: countLabelWithZero(count, singular, plural), icon, tone: 'default' as const }
}

export function countMetaItemWhenPresent(id: string, count: number, singular: string, icon: ReactNode, plural = `${singular}s`): DockListMetaItem | null {
  return count > 0 ? countMetaItem(id, count, singular, icon, plural) : null
}

/** A task's or note's tags as pills; each carries its tag, so a list can filter to it. */
export function tagMetaItems(tags: readonly string[] | undefined): DockListMetaItem[] {
  return (tags ?? []).map((tag) => ({ id: `tag:${tag}`, label: tag, icon: <Hash size={12} aria-hidden="true" />, tone: 'muted' as const, tag, ariaLabel: `Tag ${tag}` }))
}

export function textMetaItemWhenPresent(id: string, label: string, icon?: ReactNode): DockListMetaItem | null {
  return label ? { id, label, icon, tone: 'default' as const } : null
}

export function pinnedMetaItem(pinned: boolean | undefined): DockListMetaItem | null {
  return pinned
    ? { id: 'pinned', label: 'Pinned', icon: <Pin size={12} aria-hidden="true" />, tone: 'default' as const, iconOnly: true, ariaLabel: 'Pinned' }
    : null
}
