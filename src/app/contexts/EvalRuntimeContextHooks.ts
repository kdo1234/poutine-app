import { createDomainContext } from './createDomainContext'
import type { EvalRuntimeApi } from './EvalRuntimeContextTypes'

export const [EvalRuntimeInnerProvider, ] = createDomainContext<EvalRuntimeApi>('EvalRuntimeProvider')
