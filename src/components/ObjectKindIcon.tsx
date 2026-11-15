import { CalendarDays, MessageSquare } from 'lucide-react'
import { Package, CalendarCheck, GraduationCap, BookText, CalendarClock, FileText, Folder, Layers, Mic, Paperclip, SquarePen, User, ScrollText, FileChartColumn, Network } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ObjectKind } from '../domain/types'
import type { ObjectReferenceKind } from '../domain/objectReferences'
import { kindFacts } from '../domain/kindData'
import { TaskStatusIcon } from './TaskStatusIcon'

type ObjectKindIconProps = {
  kind: ObjectKind
  size?: number
}

export function ObjectKindIcon({ kind, size = 15 }: ObjectKindIconProps) {
  const render = objectIconRenderers[kindFacts[kind].objectIcon]
  if (!render) throw new Error(`No object icon for ${kind} (${kindFacts[kind].objectIcon})`)
  return render(size)
}

/**
 * The one chat/day icon branch (#5): a reference, chip or tab that is a chat, a day or an
 * object of a kind. A chat and a day are not object kinds, so they are decided here once,
 * for the drawn icon and the native symbol alike.
 */
export function ObjectReferenceKindIcon({ kind, size = 15 }: { kind: ObjectReferenceKind; size?: number }) {
  if (kind === 'chat') return <MessageSquare size={size} aria-hidden="true" />
  if (kind === 'day') return <CalendarDays size={size} aria-hidden="true" />
  return <ObjectKindIcon kind={kind} size={size} />
}

/** Lucide (or the task status mark), keyed by the descriptor's `objectIcon`, never by kind. */
const objectIconRenderers: Record<string, (size: number) => ReactNode> = {
  user: (size) => <User size={size} aria-hidden="true" />,
  folder: (size) => <Folder size={size} aria-hidden="true" />,
  'task-status': (size) => <TaskStatusIcon size={size} />,
  'file-text': (size) => <FileText size={size} aria-hidden="true" />,
  mic: (size) => <Mic size={size} aria-hidden="true" />,
  'book-text': (size) => <BookText size={size} aria-hidden="true" />,
  'scroll-text': (size) => <ScrollText size={size} aria-hidden="true" />,
  'calendar-clock': (size) => <CalendarClock size={size} aria-hidden="true" />,
  'file-chart-column': (size) => <FileChartColumn size={size} aria-hidden="true" />,
  paperclip: (size) => <Paperclip size={size} aria-hidden="true" />,
  layers: (size) => <Layers size={size} aria-hidden="true" />,
  'graduation-cap': (size) => <GraduationCap size={size} aria-hidden="true" />,
  network: (size) => <Network size={size} aria-hidden="true" />,
  'calendar-check': (size) => <CalendarCheck size={size} aria-hidden="true" />,
  package: (size) => <Package size={size} aria-hidden="true" />,
  'square-pen': (size) => <SquarePen size={size} aria-hidden="true" />,
}
