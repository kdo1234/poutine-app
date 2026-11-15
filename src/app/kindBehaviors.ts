import type { ObjectKind } from '../domain/types'
import type { ObjectWorkspacePanel } from '../platform/objectPanelIdentity'
import type { WorkspacePanelTitleDeps } from './workspacePanelTitleDeps'
import { taskPanelTitle, taskChatLabel } from './kindHooks/task.ui'
import { notePanelTitle, noteChatLabel } from './kindHooks/note.ui'
import { paperPanelTitle, paperChatLabel } from './kindHooks/paper.ui'
import { sourcePanelTitle, sourceChatLabel } from './kindHooks/source.ui'
import { routinePanelTitle, routineChatLabel } from './kindHooks/routine.ui'
import { reportPanelTitle, reportChatLabel } from './kindHooks/report.ui'
import { cardPanelTitle, cardChatLabel } from './kindHooks/card.ui'
import { transcriptPanelTitle, transcriptChatLabel } from './kindHooks/transcript.ui'
import { personPanelTitle, personChatLabel } from './kindHooks/person.ui'
import { projectPanelTitle, projectChatLabel } from './kindHooks/project.ui'

export type { WorkspacePanelTitleDeps }

export type PanelTitleFn = (objectId: string, panel: ObjectWorkspacePanel, deps: WorkspacePanelTitleDeps) => string
export type ChatLabelFn = (id: string, fallback: string, byId: object) => string

// Ui modules import workspacePanelTitleDeps.ts, not this file: a value import here would cycle.
const panelTitles = new Map<ObjectKind, PanelTitleFn>()
const chatLabels = new Map<ObjectKind, ChatLabelFn>()

function registerKindBehavior(kind: ObjectKind, panel: PanelTitleFn, chat: ChatLabelFn) {
  panelTitles.set(kind, panel)
  chatLabels.set(kind, chat)
}

registerKindBehavior('task', taskPanelTitle, taskChatLabel as ChatLabelFn)
registerKindBehavior('note', notePanelTitle, noteChatLabel as ChatLabelFn)
registerKindBehavior('paper', paperPanelTitle, paperChatLabel as ChatLabelFn)
registerKindBehavior('source', sourcePanelTitle, sourceChatLabel as ChatLabelFn)
registerKindBehavior('routine', routinePanelTitle, routineChatLabel as ChatLabelFn)
registerKindBehavior('report', reportPanelTitle, reportChatLabel as ChatLabelFn)
registerKindBehavior('card', cardPanelTitle, cardChatLabel as ChatLabelFn)
registerKindBehavior('transcript', transcriptPanelTitle, transcriptChatLabel as ChatLabelFn)
registerKindBehavior('person', personPanelTitle as PanelTitleFn, personChatLabel as ChatLabelFn)
registerKindBehavior('project', projectPanelTitle as PanelTitleFn, projectChatLabel as ChatLabelFn)

export function panelTitleFor(kind: ObjectKind): PanelTitleFn | undefined {
  return panelTitles.get(kind)
}

export function chatLabelFor(kind: ObjectKind): ChatLabelFn | undefined {
  return chatLabels.get(kind)
}
