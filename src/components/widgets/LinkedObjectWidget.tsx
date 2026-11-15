import type { ReactNode } from 'react'
import { unknownScalarText } from '../../domain/unknownText'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { paperPanelReferenceModel } from '../../app/paperPanelModel'
import { useReadModelView } from '../../app/readModel/hooks'
import type { ObjectReferenceKind } from '../../domain/objectReferences'
import { LinkedObjectReferenceDisplay } from '../ObjectPanelShared'
import type { WidgetProps } from './widgetTypes'
import { openObjectAction } from '../../app/actions/objectActions'

export default function LinkedObjectWidget({ record, field, value }: WidgetProps<'paper'>): ReactNode {
  const readModel = useReadModelView()
  const { navActions } = useNavigation()
  const references = paperPanelReferenceModel(record, { readModel })
  const kind = field.references as ObjectReferenceKind
  return (
    <LinkedObjectReferenceDisplay
      label={field.label}
      kind={kind}
      id={unknownScalarText(value) || undefined}
      title={references.linkedTaskTitle}
      exists={references.linkedTaskExists}
      onOpen={(reference, mode) => openObjectAction(navActions, { kind, id: reference.id }, mode)}
    />
  )
}
