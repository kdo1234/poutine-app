import { lazy } from 'react'
import type { ObjectKind } from '../../domain/types'
import type { LazyWidget } from './widgetTypes'

/** Which kinds a widget serves. A widget with one kind reads that kind's record type. */
export type WidgetKinds = {
  projectLocation: ObjectKind
  parentProjectLocation: 'project'
  sourceChatRef: 'task' | 'note'
  linkedObject: 'paper'
  readOnlyPeople: 'paper'
  taskParent: 'task'
  taskTeams: 'task'
  teamSubteams: 'team'
  personContact: 'person'
  routineModel: 'routine'
  routineRunsOn: 'routine'
  markdownBody: ObjectKind
}
export type WidgetName = keyof WidgetKinds

export const widgets: { [N in WidgetName]: LazyWidget<WidgetKinds[N]> } = {
  projectLocation: lazy(() => import('./ProjectLocationWidget')),
  parentProjectLocation: lazy(() => import('./ParentProjectLocationWidget')),
  sourceChatRef: lazy(() => import('./SourceChatRefWidget')),
  linkedObject: lazy(() => import('./LinkedObjectWidget')),
  readOnlyPeople: lazy(() => import('./ReadOnlyPeopleWidget')),
  taskParent: lazy(() => import('./TaskParentWidget')),
  taskTeams: lazy(() => import('./TaskTeamsWidget')),
  teamSubteams: lazy(() => import('./TeamSubteamsWidget')),
  personContact: lazy(() => import('./PersonContactWidget')),
  routineModel: lazy(() => import('./RoutineModelWidget')),
  routineRunsOn: lazy(() => import('./RoutineRunsOnWidget')),
  markdownBody: lazy(() => import('./MarkdownBodyWidget')),
}
