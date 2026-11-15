import type { PeopleFieldTarget } from '../components/panelComposition'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import type { WorkspacePanel } from './types'
import { nowDate } from '../domain/dateKeys'

export function peoplePickerTargetSummary(target: PeopleFieldTarget | null | undefined) {
  if (!target) return null
  return {
    kind: target.kind,
    recordId: target.recordId,
    draftKey: target.draftKey,
    people: target.people,
  }
}

export function workspacePanelSummary(panel: WorkspacePanel | null | undefined) {
  if (!panel) return null
  return { ...panel }
}

export function debugPeoplePickerFlow(event: string, detail: Record<string, unknown> = {}) {
  const payload = {
    at: nowDate().toISOString(),
    ...detail,
  }
  try {
    recordRuntimeDiagnostic({
      category: 'people-picker-flow',
      event,
      details: payload,
    })
  } catch {
    // best-effort: logging must never affect picker or save behavior
  }
}
