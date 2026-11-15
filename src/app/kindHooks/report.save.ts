import { userFacingError } from '../../domain/errorText/errorCore'
import { appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import type { KindSaveHooks } from './kindSaveHooks'
import type { ObjectEditorState } from '../types'
import type { ReportRecord } from '../../domain/types'

export type ReportSaveHookContext = { reportEditorState: (record: ReportRecord) => ObjectEditorState }

export const reportSaveHooks = {
  isValid: (record, ctx) => ctx.reportEditorState(record).valid,
  saveErrorEntry: (path, error) => appErrorDetailEntry(path, userFacingError(error, { action: 'save the report' })),
} satisfies KindSaveHooks<'report', ReportSaveHookContext>
