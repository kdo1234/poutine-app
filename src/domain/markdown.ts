import type { NoteRecord, TaskRecord } from './types'
import { createBlankObjectRecord } from './objectCreation'
import { tagsPatch } from './taskNoteTags'

const withoutUndefined = <T extends object>(patch: T): T => Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as T

export function createTask(name: string, patch: Partial<TaskRecord> = {}): TaskRecord {
  const { tags, ...rest } = patch
  return createBlankObjectRecord('task', { name, ...withoutUndefined(rest), ...tagsPatch(tags) })
}

export function createNote(_name: string, body = ''): NoteRecord {
  return createBlankObjectRecord('note', { body })
}
