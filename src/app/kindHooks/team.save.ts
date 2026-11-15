import { teamEditorState } from '../../domain/objectEditorState'
import type { TeamRecord } from '../../domain/types'
import type { KindSaveHooks } from './kindSaveHooks'

export type TeamSaveHookContext = {
  teamRecords: TeamRecord[]
  draftField: (key: string, field: string, fallback: unknown) => unknown
  teamGraphEdges?: Parameters<typeof teamEditorState>[1]['teamGraphEdges']
}

export const teamSaveHooks = {
  // The sub-team graph check, over the read model's edges.
  isValid: (record, ctx) => teamEditorState(record, { teamRecords: ctx.teamRecords, draftField: ctx.draftField as never, teamGraphEdges: ctx.teamGraphEdges }).valid,
} satisfies KindSaveHooks<'team', TeamSaveHookContext>
