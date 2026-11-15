import { createBlankObjectRecord } from './objectCreation'
import { nowDate } from './dateKeys'
import type { CardRecord } from './types'
import { kindNewLabel } from './kindLabels'
import { objectTitleLine } from './objectTitles'

/**
 * Flashcard objects are TOML files in `card/` with the shared schedule fields
 * (`dueDate`, `intervalDays`, …) and FSRS-5 memory state
 * (src/domain/cardScheduling.ts). Reviews write FSRS. New cards start at ease 2.5 with a
 * zero interval and are due the Learn day they are created (LR13), so they enter the
 * review queue immediately.
 */
export function createBlankCardRecord(patch: Partial<CardRecord> = {}, now = nowDate()): CardRecord {
  return createBlankObjectRecord('card', patch, now)
}

const cardTitleMaxLength = 80

/** First line of the front text, trimmed for previews/tab titles. */
export function cardDisplayTitle(record: Pick<CardRecord, 'id' | 'front'>): string {
  const firstLine = objectTitleLine('card', record)
  if (!firstLine) return kindNewLabel('card')
  return firstLine.length > cardTitleMaxLength ? `${firstLine.slice(0, cardTitleMaxLength - 1)}…` : firstLine
}
