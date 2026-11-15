import type { ReactNode } from 'react'
import { MonitorSmartphone } from 'lucide-react'
import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { routineRunsOnChoice, routineRunsOnSelectField } from '../../app/routinePanelModel'
import { useRoutineDeviceDirectory } from '../../app/useRoutineDeviceDirectory'
import { FieldError } from '../FieldError'
import { SchemaFieldInput } from '../SchemaFieldInput'
import { unknownScalarText } from '../../domain/unknownText'
import type { WidgetProps } from './widgetTypes'

/** The device a routine runs on: a select over the known devices, with the choice's warning line. Draws nothing when the choice isn't editable. */
export default function RoutineRunsOnWidget({ recordId, record, disabled, error, onChange }: WidgetProps<'routine'>): ReactNode {
  const { draftField } = useVaultDrafts()
  const directory = useRoutineDeviceDirectory()
  const runsOn = routineRunsOnChoice(draftField<string>(recordId, 'runsOnDeviceId', record.runsOnDeviceId ?? ''), directory)
  if (!runsOn.editable) return null
  const labels = new Map<string, string>([['', 'Choose a device…'], ...runsOn.options.map((option) => [option.id, option.name] as [string, string])])
  return (
    <>
      <SchemaFieldInput
        field={routineRunsOnSelectField([...(runsOn.value ? [] : ['']), ...runsOn.options.map((option) => option.id)])}
        value={runsOn.value}
        disabled={disabled}
        icon={<MonitorSmartphone size={15} aria-hidden="true" />}
        enumOptionLabel={(id) => labels.get(id) ?? id}
        onChange={(next) => onChange('runsOnDeviceId', unknownScalarText(next))}
      />
      {runsOn.warning || error ? <FieldError>{runsOn.warning ?? error}</FieldError> : null}
    </>
  )
}
