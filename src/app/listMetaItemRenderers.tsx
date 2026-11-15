import { CalendarDays, FileText, Link as LinkIcon, MessageSquare, Timer, User, Users, type LucideIcon } from 'lucide-react'
import { isObjectKind } from '../domain/objectKindConfig'
import { iconForObjectKind } from './sidebarRegistry'
import type { ObjectKind } from '../domain/types'
import { countMetaItemWhenPresent, pinnedMetaItem, textMetaItemWhenPresent, type DockListMetaItem } from '../domain/objectDockModel'
import { objectListPersonReferenceMetaId, objectListPersonReferenceSummaryLabel, type ObjectListCountMetaConfig, type ObjectListMetaIconKey, type ObjectListPersonReferenceMetaEntry, type ObjectListTextMetaEntry, type ObjectListTextMetaIconKey } from '../domain/objectListConfig'

// A meta icon named after an object kind is that kind's own icon (iconForObjectKind); the rest are listed here.
const objectListMetaIconRenderers = {
  participant: Users,
} as const satisfies Record<Exclude<ObjectListMetaIconKey, ObjectKind>, LucideIcon>

const objectListTextMetaIconRenderers = {
  calendar: CalendarDays,
  duration: Timer,
  file: FileText,
  link: LinkIcon,
  chat: MessageSquare,
} as const satisfies Record<Exclude<ObjectListTextMetaIconKey, ObjectKind>, LucideIcon>

const objectListPersonMetaIconRenderers = {
  user: User,
  users: Users,
} as const satisfies Record<ObjectListPersonReferenceMetaEntry['config']['icon'], LucideIcon>

function renderMetaIcon(Icon: LucideIcon) {
  return <Icon size={12} aria-hidden="true" />
}

function metaIconForConfig(icon: ObjectListMetaIconKey) {
  return isObjectKind(icon) ? iconForObjectKind(icon, { size: 12 }) : renderMetaIcon(objectListMetaIconRenderers[icon])
}

function textMetaIconForConfig(icon: ObjectListTextMetaIconKey) {
  return isObjectKind(icon) ? iconForObjectKind(icon, { size: 12 }) : renderMetaIcon(objectListTextMetaIconRenderers[icon])
}

function configuredCountMetaItem(config: ObjectListCountMetaConfig, count: number): DockListMetaItem | null {
  return countMetaItemWhenPresent(config.id, count, config.singular, metaIconForConfig(config.icon))
}

function configuredTextMetaItem(entry: ObjectListTextMetaEntry): DockListMetaItem | null {
  return textMetaItemWhenPresent(entry.config.id, entry.label, textMetaIconForConfig(entry.config.icon))
}

export function configuredTextMetaItems(entries: readonly ObjectListTextMetaEntry[]): DockListMetaItem[] {
  return entries
    .map(configuredTextMetaItem)
    .filter((item): item is DockListMetaItem => Boolean(item))
}

export function configuredCountMetaItems(items: ReadonlyArray<{ config: ObjectListCountMetaConfig; count: number }>): DockListMetaItem[] {
  return items
    .map(({ config, count }) => configuredCountMetaItem(config, count))
    .filter((item): item is DockListMetaItem => Boolean(item))
}

export function personReferenceMetaItems(entry: ObjectListPersonReferenceMetaEntry): DockListMetaItem[] {
  const { config, refs } = entry
  const firstRef = refs[0]
  if (!firstRef) return []
  const Icon = objectListPersonMetaIconRenderers[config.icon]
  const totalCount = Math.max(entry.totalCount ?? refs.length, refs.length)
  return [{
    id: objectListPersonReferenceMetaId(firstRef.id, config),
    label: objectListPersonReferenceSummaryLabel(firstRef.label, totalCount),
    icon: renderMetaIcon(Icon),
    tone: 'default' as const,
    personId: firstRef.id,
  }]
}

type MetaItemGroup = DockListMetaItem | null | undefined | readonly (DockListMetaItem | null | undefined)[]

function listMetaItems(...groups: readonly MetaItemGroup[]): DockListMetaItem[] {
  const items: DockListMetaItem[] = []
  for (const group of groups) {
    const candidates: readonly (DockListMetaItem | null | undefined)[] = Array.isArray(group) ? group : [group]
    for (const item of candidates) {
      if (item) items.push(item)
    }
  }
  return items
}

export function pinnedListMetaItems(pinned: boolean | undefined, ...groups: readonly MetaItemGroup[]): DockListMetaItem[] {
  return listMetaItems(pinnedMetaItem(pinned), ...groups)
}
