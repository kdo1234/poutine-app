import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { isObjectKind, objectKindUiLabel } from '../domain/objectKindConfig'
import type { FieldProblem } from './objectFormModel'
import type { WorkspacePanel } from './types'

/** The fields of a closing panel that keep its draft from saving (SAVE-VALID); none for a panel that is not an object's. */
export type PanelFieldProblems = (panel: WorkspacePanel) => readonly FieldProblem[]

/**
 * What must be corrected before the closing tabs can save, one line per failing field (SAVE-VALID). With several
 * tabs each line names its tab's kind, so two tasks' empty names read apart.
 */
function lostEditsFieldLines(panels: readonly WorkspacePanel[], problems: PanelFieldProblems): string[] {
  return panels.flatMap((panel) => problems(panel).map((problem) => (
    panels.length > 1 && isObjectKind(panel.type) ? `${objectKindUiLabel(panel.type)}: ${problem.message}` : problem.message
  )))
}

/**
 * The question a close asks when edits in the closing tabs cannot be saved (A5). Keep editing is the default. It
 * names each failing field (SAVE-VALID); a tab with none (a transcript not saved yet) keeps the general sentence.
 */
export function closeWithLostEditsQuestion(panels: readonly WorkspacePanel[], problems: PanelFieldProblems = () => []) {
  const these = panels.length === 1 ? 'This tab has' : `${panels.length} tabs have`
  const lines = lostEditsFieldLines(panels, problems)
  return {
    title: 'Close without saving?',
    message: lines.length > 0
      ? `${these} changes that can't be saved until you correct:\n${lines.join('\n')}\n\nClosing discards them.`
      : `${these} changes that have not been saved: a field needs fixing, or the transcript has not been saved yet. Closing discards them.`,
    confirmTitle: 'Close and discard',
    cancelTitle: 'Keep editing',
  }
}

export function confirmCloseWithLostEdits(panels: readonly WorkspacePanel[], problems?: PanelFieldProblems): Promise<boolean> {
  return confirmDestructiveAction(closeWithLostEditsQuestion(panels, problems))
}
