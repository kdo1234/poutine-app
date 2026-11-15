import { openComponentRows } from './componentRowLinks'
import type { ModelSetupAction } from '../domain/modelPickerRows'

/** The setup step of a not-ready model row: an install selects its Settings → Components rows; each step ends in Settings. */
export function runModelSetupAction(action: ModelSetupAction, openSettings: () => void): void {
  if (action.kind === 'install') openComponentRows(action.rowIds)
  openSettings()
}
