import { teamEditorState } from '../../domain/objectEditorState'
import { teamGraphEdgesFromRead } from '../../domain/teams'
import type { LayerHooks } from './kindHooks'

export const teamUiHooks = {
  editorState: (record, { deps, view }) => teamEditorState(record, { teamRecords: deps.records.team, draftField: deps.draftField, teamGraphEdges: teamGraphEdgesFromRead(view ? view.state('teamSubteamEdges', {}) : undefined) }),
} satisfies LayerHooks<'ui', 'team'>
