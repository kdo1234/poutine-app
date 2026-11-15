import type { ReactNode } from 'react'
import { useOptionalModelConfig } from '../../app/contexts/ModelConfigContextHooks'
import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { defaultModelForDeviceClass } from '../../app/appState'
import { getDeviceClass } from '../../app/deviceClass'
import { routineModelOptions } from '../../app/routinePanelModel'
import { providerDisplayName } from '../../domain/harnessRegistry'
import { routineModelConfig } from '../../domain/routineModel'
import type { RoutineRecord } from '../../domain/types'
import { ModelPicker } from '../ModelPicker'
import type { WidgetProps } from './widgetTypes'

/** The routine's model: one pick writes `modelProvider`, `model` and `modelBaseUrl` together. */
export default function RoutineModelWidget({ recordId, record, disabled, onChange }: WidgetProps<'routine'>): ReactNode {
  const { draftField } = useVaultDrafts()
  const defaultModel = useOptionalModelConfig()?.selectedModel ?? defaultModelForDeviceClass(getDeviceClass())
  const read = (key: 'modelProvider' | 'model' | 'modelBaseUrl') => draftField<string>(recordId, key, record[key] ?? '')
  return (
    <ModelPicker
      label="Model"
      value={routineModelConfig({ modelProvider: read('modelProvider') as RoutineRecord['modelProvider'], model: read('model'), modelBaseUrl: read('modelBaseUrl') })}
      options={routineModelOptions}
      defaultLabel={`Default (${providerDisplayName(defaultModel.provider)} · ${defaultModel.model})`}
      disabled={disabled}
      onChange={(next) => {
        onChange('modelProvider', next?.provider ?? '')
        onChange('model', next?.model ?? '')
        onChange('modelBaseUrl', next?.baseUrl ?? '')
      }}
    />
  )
}
