import { officialTaskExtractorRelativePath } from '../domain/vaultConfigPaths'
import { parseTaskEvalTomlObject, taskEvalHasField } from '../eval/taskEvalToml'
import { tomlStringValue } from '../domain/tomlReader'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { platformApi } from '../platform/platformApi'
import { readVaultFile, unreadableFileError } from './vaultFileRead'
import { updateVaultTextFile } from './vaultTextFileWrite'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { nowDate } from '../domain/dateKeys'

export type OfficialTaskExtractorConfig = {
  format: 'poutine.official_task_extractor.v1'
  createdAt: string
  updatedAt: string
  extractorPrompt: string
  runtimeContract: string
  datePolicy: string
  peopleToolContextTemplate: string
}

const officialTaskExtractorFormat = 'poutine.official_task_extractor.v1'
const defaultTimestamp = '2026-05-17T00:00:00.000Z'

export const defaultOfficialTaskExtractorConfig: OfficialTaskExtractorConfig = {
  format: officialTaskExtractorFormat,
  createdAt: defaultTimestamp,
  updatedAt: defaultTimestamp,
  extractorPrompt: [
    'As a project manager:',
    '',
    '1. Identify actionable tasks from meeting notes by checking if they involve doing, reviewing, researching, evaluating, delivering, updating, finalizing, answering, comparing, or preparing something explicitly stated in the input.',
    '2. Exclude filler content and vague discussion.',
    '3. For each task:',
    '   - title: Concise verb phrase describing the work.',
    '   - assignees: YAML array of person IDs from query_people only, even when there is only one assignee.',
    '   - dueDateEvidence: Exact deadline phrase from the input, if one exists.',
    '   - dueDate: YYYY-MM-DD only when dueDateEvidence can be resolved by the date policy using current_date or its weekday; do not resolve vague dates like "soon" or "ASAP".',
    '   - urgent: true only for explicit high-priority language such as critical, urgent, must happen immediately, or very high priority; otherwise false.',
    '4. Return YAML only as a top-level array. Return [] if no actionable tasks are found.',
    '',
    'Ensure all concrete assigned work items are extracted, even if they lack urgency or deadlines.',
    'Do not invent tasks to fill missing metadata. If a task has no deadline, omit dueDate; do not create a task such as "define a deadline". If a task has no assignee, leave assignees empty; do not create an assignment-resolution task.',
    'Extract only work explicitly stated or directly requested in <discussion_input>.',
    'Map first names to person IDs and create concise accountable titles.',
    'Ignore filler, greetings, weather, coffee, weekend chatter, and general commentary that do not assign or describe work.',
  ].join('\n'),
  runtimeContract: [
    '{{extractorPrompt}}',
    '',
    '### Date Policy',
    '{{datePolicy}}',
    '',
    '### People Context',
    '{{peopleToolContext}}',
    '',
    '<discussion_input>',
    '{{input}}',
    '</discussion_input>',
  ].join('\n'),
  datePolicy: [
    '- Use current_date.date and current_date.weekday as the only anchor for relative due dates.',
    '- Extract dueDateEvidence as the exact input phrase that states the deadline.',
    '- Set dueDate only when dueDateEvidence has a specific date or a clear relative date.',
    '- Interpret today, end of today, EOD, and COB as current_date.date.',
    '- Interpret tomorrow as the next calendar day.',
    '- Interpret this week, end of this week, end of the week, and by the end of the week as the coming Friday.',
    '- Interpret next week, by next week, end of next week, and by the end of next week as the Friday at the end of next week.',
    '- Interpret plain weekday names and phrases like by Friday as the next occurrence of that weekday.',
    '- Interpret next weekday as that weekday in the next Monday-Sunday week.',
    '- Interpret this weekend as the coming Sunday and next weekend as the Sunday after the coming Sunday.',
    '- Interpret early next week as next Monday, mid next week as next Wednesday, and late next week as next Friday.',
    '- Interpret end of this month as the last day of the current month and end of next month as the last day of next month.',
    '- Interpret in N days as N calendar days from current_date.date.',
    '- Interpret in a week and within a week as seven calendar days from current_date.date.',
    '- Omit dueDate for vague timing such as soon, ASAP, very soon, next few days, or end of sprint unless a separate resolvable date phrase is also stated.',
  ].join('\n'),
  peopleToolContextTemplate: [
    'Read-only query tool context for task extraction.',
    'Use current_date.date and current_date.weekday as the only anchor when interpreting relative due dates.',
    'Use query_people items to resolve assignees: they are the people the input mentions (by name or email) plus the current user (isCurrentUser). Assignees must be person IDs from query_people.items[].id; when two people share a name, the email tells them apart.',
    '',
    '{{currentDateTool}}',
    '{{queryPeopleTool}}',
  ].join('\n'),
}

function tomlLine(key: keyof OfficialTaskExtractorConfig, value: string) {
  return `${key} = ${tomlStringValue(value)}`
}

function requireString(record: Record<string, unknown>, field: keyof OfficialTaskExtractorConfig, issues: string[]) {
  if (!taskEvalHasField(record, field)) issues.push(`Missing required string field: ${field}.`)
  else if (typeof record[field] !== 'string') issues.push(`Field ${field} must be a string.`)
}

export function officialTaskExtractorConfigPath(root: string) {
  return joinVaultPath(root, officialTaskExtractorRelativePath)
}

function validateOfficialTaskExtractorObject(record: Record<string, unknown>) {
  const issues: string[] = []
  if (record.format !== officialTaskExtractorFormat) issues.push(`Expected format "${officialTaskExtractorFormat}".`)
  ;['createdAt', 'updatedAt', 'extractorPrompt', 'runtimeContract', 'datePolicy', 'peopleToolContextTemplate'].forEach((field) => {
    requireString(record, field as keyof OfficialTaskExtractorConfig, issues)
  })
  return issues
}

/**
 * Why a task extractor TOML draft can't be saved, in words for the field (CW9, FR60): the line
 * and cause of a syntax error, or the field that is missing or wrong. Null when it is valid.
 */
export function officialTaskExtractorConfigProblem(text: string): string | null {
  const { parsed, issues } = parseTaskEvalTomlObject(text)
  const issue = parsed ? validateOfficialTaskExtractorObject(parsed)[0] : issues[0] ?? 'it could not be read.'
  if (!issue) return null
  const atLine = /\bat line (\d+): (.*)$/u.exec(issue)
  return atLine ? `The task extractor settings have an error on line ${atLine[1]}: ${atLine[2]}` : `The task extractor settings have an error: ${issue}`
}

export function parseOfficialTaskExtractorConfig(text: string): OfficialTaskExtractorConfig | null {
  const { parsed } = parseTaskEvalTomlObject(text)
  if (!parsed || validateOfficialTaskExtractorObject(parsed).length > 0) return null
  return parsed as OfficialTaskExtractorConfig
}

export function serializeOfficialTaskExtractorConfig(config: OfficialTaskExtractorConfig) {
  return `${[
    tomlLine('format', config.format),
    tomlLine('createdAt', config.createdAt),
    tomlLine('updatedAt', config.updatedAt),
    tomlLine('extractorPrompt', config.extractorPrompt),
    tomlLine('runtimeContract', config.runtimeContract),
    tomlLine('datePolicy', config.datePolicy),
    tomlLine('peopleToolContextTemplate', config.peopleToolContextTemplate),
  ].join('\n')}\n`
}

/**
 * Loads the official extractor config. Loads never write (FR36): an absent file reads as the
 * defaults, held in memory until the first edit saves it; an unreadable file throws and is never
 * overwritten (READ-2), and a file in another format throws.
 */
export async function loadOfficialTaskExtractorConfig(root: string): Promise<OfficialTaskExtractorConfig> {
  const api = platformApi()
  if (!api?.readFile || root === noVaultSelectedLabel) return defaultOfficialTaskExtractorConfig
  const path = officialTaskExtractorConfigPath(root)
  const read = await readVaultFile(path)
  if (read.status === 'unreadable') throw unreadableFileError(path, read.message)
  if (read.status === 'absent') return defaultOfficialTaskExtractorConfig
  const config = parseOfficialTaskExtractorConfig(read.text)
  if (!config) throw new Error(`Unsupported official task extractor format. Expected "${officialTaskExtractorFormat}".`)
  return config
}

/**
 * Saves the extractor only when `config` differs from `saved` (the config the app last loaded
 * or saved), compare-before-write against that: a file on disk that does not parse, or that
 * changed since it was loaded, is refused and left as it is (READ-2). Nothing is written when
 * the draft is unchanged, so a System Prompt edit never rewrites the extractor.
 */
export async function saveOfficialTaskExtractorConfig(root: string, config: OfficialTaskExtractorConfig, saved: OfficialTaskExtractorConfig) {
  const path = officialTaskExtractorConfigPath(root)
  const savedContent = serializeOfficialTaskExtractorConfig(saved)
  if (serializeOfficialTaskExtractorConfig(config) === savedContent) return { path, config: saved, content: savedContent, written: false }
  const api = platformApi()
  if (!api?.writeFile && !api?.writeFileIfUnchanged && !api?.queueVaultTextWrite) throw new Error('Vault API is unavailable.')
  const updated = { ...config, updatedAt: nowDate().toISOString() }
  const content = serializeOfficialTaskExtractorConfig(updated)
  await updateVaultTextFile(path, {
    next: (current) => {
      if (current === null) return content
      const onDisk = parseOfficialTaskExtractorConfig(current)
      if (!onDisk) throw new Error(`${officialTaskExtractorRelativePath} could not be read, so it was not overwritten. Fix the file or remove it, then reload the extractor.`)
      if (serializeOfficialTaskExtractorConfig(onDisk) !== savedContent) throw new Error(`${officialTaskExtractorRelativePath} changed on disk since it was loaded, so it was not overwritten. Reload the extractor, then edit it again.`)
      return content
    },
  })
  return { path, config: updated, content, written: true }
}
