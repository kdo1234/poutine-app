import { createDomainContext } from './createDomainContext'
import type { RecordActionsApi } from './RecordActionsContextTypes'

export const [RecordActionsInnerProvider, useRecordActions] = createDomainContext<RecordActionsApi>('RecordActionsProvider')
