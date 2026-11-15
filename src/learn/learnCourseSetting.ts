import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { logRuntimeError } from '../services/logger'
import { patchVaultSettings } from '../services/vaultSettingsWrite'

/**
 * Writes a chosen course into the vault's settings/settings.yaml (only that field), so it reaches every
 * device (STORE-8). The value is `courseChoiceValue`; `openingCourseId` reads it. Learn's course choice has
 * no device copy. A failed save leaves a trace and the course stays on screen until the panel closes.
 */
export async function saveLearnCourseChoice(root: string, choice: string): Promise<void> {
  if (!root || root === noVaultSelectedLabel) return
  try {
    await patchVaultSettings(root, { learnCourseChoice: choice })
  } catch (error) {
    logRuntimeError('learn.course_choice_save_failed', error)
  }
}
