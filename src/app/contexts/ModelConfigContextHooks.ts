import { useContext } from 'react'
import { createDomainContext } from './createDomainContext'
import type { ModelConfigApi } from './ModelConfigContextTypes'

const [ModelConfigInnerProvider, useModelConfig, ModelConfigContext] = createDomainContext<ModelConfigApi>('ModelConfigProvider')
export { ModelConfigInnerProvider, useModelConfig }

/** The model config when a provider is present, else null (for optional features such as Learn's Explain it back). */
export function useOptionalModelConfig(): ModelConfigApi | null {
  return useContext(ModelConfigContext)
}
