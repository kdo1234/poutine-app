import { firstAtLineStart } from '../domain/textSpans.ts'
import { parseSpecToml, tomlSyntaxProblem } from '../domain/tomlReader'
/**
 * The flat spec-TOML key/value reader shared by eval config files and the official task
 * extractor config (src/services/taskExtractorConfig.ts). Split from taskEvalFiles.ts
 * so loading the extractor config at vault open does not pull the eval file
 * validators into the startup chunk (tests/perf/bundleBudget.perf.test.ts). Text values are
 * written by the vault's one TOML writer (tomlReader.tomlStringValue, D6).
 */
export function taskEvalValueType(value: unknown) {
  if (Array.isArray(value)) return 'array'
  if (value === null) return 'null'
  return typeof value
}

export function taskEvalHasField(record: Record<string, unknown>, field: string) {
  return Object.prototype.hasOwnProperty.call(record, field)
}

/** A flat config value: text, a number, true/false, or a list of text. */
function isTaskEvalTomlValue(value: unknown) {
  if (Array.isArray(value)) return value.every((item) => typeof item === 'string')
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

export function parseTaskEvalTomlObject(text: string) {
  if (text.trimStart().startsWith('{')) {
    return { parsed: null, issues: ['JSON syntax is not supported for eval config files. Use TOML config files.'] }
  }
  if (firstAtLineStart(text, /format\s*:/g)) {
    return { parsed: null, issues: ['YAML syntax is not supported for eval config files. Use TOML key/value config files.'] }
  }
  // Spec TOML through the one reader (parseSpecToml, D6/D8): no second TOML dialect here.
  let record: Record<string, unknown>
  try {
    record = parseSpecToml(text)
  } catch (error) {
    const problem = tomlSyntaxProblem(error)
    return { parsed: null, issues: [`Invalid TOML${problem.line === null ? '' : ` at line ${problem.line}`}: ${problem.cause}.`] }
  }
  const unsupported = Object.keys(record).find((key) => !isTaskEvalTomlValue(record[key]))
  if (unsupported !== undefined) {
    return { parsed: null, issues: [`Invalid TOML: "${unsupported}" must be text, a number, true/false or a list of text, found ${taskEvalValueType(record[unsupported])}.`] }
  }
  if (Object.keys(record).length === 0) {
    return { parsed: null, issues: ['File root must be a TOML object, found null.'] }
  }
  return { parsed: record, issues: [] }
}
