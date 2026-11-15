import type { ReactNode } from 'react'
import { TaskTeamsField } from '../TaskTeamsField'
import type { WidgetProps } from './widgetTypes'

/** The teams that own a task. `TaskTeamsField` stays whole: its Claim button is why this isn't the default list control. */
export default function TaskTeamsWidget({ record, disabled }: WidgetProps<'task'>): ReactNode {
  return <TaskTeamsField task={record} disabled={disabled} />
}
