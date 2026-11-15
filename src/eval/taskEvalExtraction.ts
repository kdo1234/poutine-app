import { normalizeTaskDueDate } from './dueDateNormalizer'
import { type EvalExtractionParseResult, validateEvalExtractionOutput } from './taskSuggestionParsing'

export function normalizeEvalExtractionResult(result: EvalExtractionParseResult, currentDate: string) {
  const normalizations = result.actual.map((task) => normalizeTaskDueDate(task, currentDate))
  const normalized = {
    ...result,
    actual: normalizations.map(({ task }) => task),
  }
  return {
    ...normalized,
    dueDateDiagnostics: normalizations.map(({ diagnostic }) => diagnostic).filter(Boolean),
    ...validateEvalExtractionOutput(normalized),
  }
}
