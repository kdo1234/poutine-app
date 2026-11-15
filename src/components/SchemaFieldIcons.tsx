import {
  BadgeAlert,
  CalendarCheck,
  CalendarDays,
  FileClock,
  Flag,
  Heart,
  ListTodo,
  Text,
} from 'lucide-react'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { ObjectKindIcon } from './ObjectKindIcon'
import { TaskStatusIcon } from './TaskStatusIcon'

export function schemaFieldIcon(field: ObjectFieldSchema, value?: string | boolean, size = 15) {
  if (field.ui.icon === 'letterF') return <span className="schema-letter-square-icon" aria-hidden="true">f</span>
  if (field.ui.icon === 'letterL') return <span className="schema-letter-square-icon" aria-hidden="true">l</span>
  if (field.ui.icon === 'title') return <span className="schema-number-square-icon" aria-hidden="true">#</span>
  if (field.ui.icon === 'status') return <TaskStatusIcon status={String(value || 'new')} size={size} />
  if (field.ui.icon === 'favorite') return <Heart size={size} aria-hidden="true" />
  if (field.ui.icon === 'urgent') return <Flag className="schema-flag-icon" size={size} fill="currentColor" aria-hidden="true" />
  if (field.ui.icon === 'due') return (
    <span className="schema-calendar-badge-icon" aria-hidden="true">
      <CalendarDays size={size} />
      <BadgeAlert size={9} />
    </span>
  )
  if (field.ui.icon === 'completed') return <CalendarCheck size={size} aria-hidden="true" />
  if (field.ui.icon === 'letterP') return <span className="schema-letter-square-icon" aria-hidden="true">p</span>
  // #5: a reference field shows its kind's one icon (ObjectKindIcon), so a paper is never a note.
  if (field.references) return <ObjectKindIcon kind={field.references} size={size} />
  if (field.type === 'date' || field.type === 'datetime') return <CalendarDays size={size} aria-hidden="true" />
  if (field.type === 'enum') return <ListTodo size={size} aria-hidden="true" />
  if (field.key === 'updatedAt' || field.key === 'createdAt') return <FileClock size={size} aria-hidden="true" />
  return <Text size={size} aria-hidden="true" />
}
