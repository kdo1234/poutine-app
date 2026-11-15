import { normalizeDueDatePhrase } from './datePolicy'

export type DueDateNormalizationTarget = {
  dueDate?: string
  dueDateEvidence?: string
}

export function normalizeTaskDueDate<T extends DueDateNormalizationTarget>(task: T, currentDate: string): { task: T & DueDateNormalizationTarget; diagnostic: string } {
  const evidence = task.dueDateEvidence?.trim() || task.dueDate?.trim() || ''
  if (!evidence) return { task, diagnostic: '' }
  const normalized = normalizeDueDatePhrase(evidence, currentDate)
  if (normalized.dueDate) {
    return {
      task: {
        ...task,
        dueDate: normalized.dueDate,
        ...(task.dueDateEvidence || task.dueDate !== normalized.dueDate ? { dueDateEvidence: evidence } : {}),
      },
      diagnostic: task.dueDate !== normalized.dueDate
        ? `dueDate normalized: "${evidence}" -> ${normalized.dueDate} (${normalized.reason})`
        : '',
    }
  }
  if (task.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)) {
    const withoutDueDate = { ...task }
    delete withoutDueDate.dueDate
    return {
      task: {
        ...withoutDueDate,
        dueDateEvidence: evidence,
      },
      diagnostic: `dueDate omitted: "${evidence}" (${normalized.reason})`,
    }
  }
  return {
    task: {
      ...task,
      ...(task.dueDateEvidence ? { dueDateEvidence: evidence } : {}),
    },
    diagnostic: normalized.reason === 'unresolved evidence' ? `dueDate unresolved: "${evidence}"` : '',
  }
}
