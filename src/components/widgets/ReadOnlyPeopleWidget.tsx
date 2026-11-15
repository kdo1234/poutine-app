import type { ReactNode } from 'react'
import { useReferences } from '../../app/contexts/ReferencesContextHooks'
import { ReadOnlyPeopleField } from '../ObjectPanelShared'
import type { WidgetProps } from './widgetTypes'

export default function ReadOnlyPeopleWidget({ value }: WidgetProps<'paper'>): ReactNode {
  const { personNamesForIds } = useReferences()
  return <ReadOnlyPeopleField personIds={Array.isArray(value) ? value.map(String) : []} personNamesForIds={personNamesForIds} />
}
