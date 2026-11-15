import syncSidecars from '../../shared/contracts/sync-sidecars/paths.json' with { type: 'json' }

/**
 * The TypeScript reader of `.poutine/sync/conflict-inbox.json`, the one parser of that file here
 * (the Swift one is `ConflictInboxFile`). Both follow shared/contracts/conflict-inbox/cases.json:
 * a missing or blank file is an empty inbox; text that is not a list of entries that each have
 * an id throws, so no caller rewrites the file from an empty list and wipes another writer's
 * entries (STORE-4, READ-2). Keys this code does not know stay on the entry.
 */
export type ConflictInboxEntryRecord = Record<string, unknown>

export function parseConflictInbox(text: string | null): ConflictInboxEntryRecord[] {
  if (text === null || !text.trim()) return []
  const parsed = JSON.parse(text) as unknown
  if (!Array.isArray(parsed)) throw new Error(`${syncSidecars.conflictInbox} is not a list of conflicts; it was left unchanged.`)
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || typeof (entry as ConflictInboxEntryRecord).id !== 'string') {
      throw new Error(`${syncSidecars.conflictInbox} holds an entry that is not a conflict; it was left unchanged.`)
    }
  }
  return parsed as ConflictInboxEntryRecord[]
}
