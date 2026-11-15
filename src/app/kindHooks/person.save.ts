import type { KindSaveHooks } from './kindSaveHooks'
import { settledSaveResult } from '../workspacePanelDraft'

export type PersonSaveHookContext = {
  renamePerson: (request: { personId?: string; firstName?: string; lastName?: string }) => string | false | Promise<string | false>
}

export const personSaveHooks = {
  // Minted id, panel re-key, read on miss, create-only: the hand save keeps them. The panel's own
  // First/Last drafts (undefined: the saved record's stand), never its display label (KIND-3).
  saveRoute: (personId, _panel, deps, ctx) => {
    const textDraft = (field: string) => {
      const value = deps.draftField(personId, field, undefined)
      return typeof value === 'string' ? value : undefined
    }
    const firstName = textDraft('firstName')
    const lastName = textDraft('lastName')
    const savedPanelId = ctx.renamePerson({
      personId: personId || undefined,
      ...(firstName !== undefined ? { firstName } : {}),
      ...(lastName !== undefined ? { lastName } : {}),
    })
    return settledSaveResult(savedPanelId, (id) => (typeof id === 'string' && id) || undefined)
  },
} satisfies KindSaveHooks<'person', PersonSaveHookContext>
