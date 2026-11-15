import type { OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import type { PersonRecord } from '../domain/types'
import type {
  TaskEvalConfigFile,
  TaskEvalPromptFile,
  TaskEvalScenarioContext,
  TaskExtractionEvalExpectedOutput,
  TaskExtractionEvalPair,
} from '../app/types'
import { localDateKey } from '../app/uiText'
import { escapeUntrusted, untrustedBlock, untrustedJson } from '../domain/untrustedBlock'
import { compareText } from '../domain/appLocale'
import { escapeRegExp } from '../domain/regExpEscape'

export type QueryPeopleForEval = (query: string) => unknown
export type TaskEvalPromptTemplateValues = Record<string, unknown>

function stringifyTaskEvalPromptValue(value: unknown) {
  if (typeof value === 'string') return value
  return untrustedJson(value)
}

export function renderTaskEvalPromptTemplate(template: string, values: TaskEvalPromptTemplateValues) {
  return Object.entries(values).reduce((text, [key, value]) => {
    const rendered = key === 'input' ? escapeUntrusted(stringifyTaskEvalPromptValue(value)) : stringifyTaskEvalPromptValue(value)
    return text
      .replaceAll(`{{${key}}}`, rendered)
      .replaceAll(`<${key}>`, rendered)
  }, template).trim()
}

export function toolSection(name: string, value: unknown) {
  return untrustedBlock(name, untrustedJson(value))
}

/** Weekday names are rendered in English in UTC, so a prompt reads the same on every machine (EVAL-3). */
const evalWeekdayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' })

export function currentDateTool(anchorDate = localDateKey()) {
  return {
    date: anchorDate,
    weekday: weekdayForEvalDate(anchorDate),
    format: 'YYYY-MM-DD',
  }
}

export function weekdayForEvalDate(currentDate: string) {
  const date = new Date(`${currentDate}T12:00:00Z`)
  return Number.isNaN(date.getTime()) ? '' : evalWeekdayFormat.format(date)
}

export function taskEvalAssigneeContext(people: Iterable<Pick<PersonRecord, 'id' | 'firstName'>>) {
  const assignees = [...people]
    .filter((person) => person.firstName.trim() && person.id.trim())
    .sort((left, right) => compareText(left.firstName, right.firstName))
    .slice(0, 50)
  if (assignees.length === 0) return ''
  return [
    'Available assignees:',
    ...assignees.map((person) => `- ${person.firstName}: ${person.id}`),
  ].join('\n')
}

export function taskEvalPeopleToolContext(template: string, queryPeople: QueryPeopleForEval, query = '', currentDate = localDateKey()) {
  return renderTaskEvalPromptTemplate(template, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    currentDateTool: toolSection('current_date', currentDateTool(currentDate)),
    queryPeopleTool: toolSection('query_people', queryPeople(query)),
  })
}

export function officialTaskExtractorRuntimePrompt(config: OfficialTaskExtractorConfig, input: string, currentDate: string, queryPeople: QueryPeopleForEval) {
  const peopleToolContext = taskEvalPeopleToolContext(config.peopleToolContextTemplate, queryPeople, input, currentDate)
  const extractorPrompt = renderTaskEvalPromptTemplate(config.extractorPrompt, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    datePolicy: config.datePolicy,
    peopleToolContext,
    input,
  })
  return renderExtractionRuntimeContract(config.runtimeContract, extractorPrompt, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    datePolicy: config.datePolicy,
    peopleToolContext,
    input,
  })
}

function taskEvalInputGeneratorContext(promptFile: TaskEvalPromptFile, expectedOutput: TaskExtractionEvalExpectedOutput, currentDate: string, availableAssignees: string) {
  return renderTaskEvalPromptTemplate(promptFile.inputGeneratorContextTemplate, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    requiredDeadlinePhrase: expectedOutput.generatedDueDatePhrase ?? 'none',
    availableAssignees,
  })
}

function taskEvalOutputGeneratorContext(
  promptFile: TaskEvalPromptFile,
  currentDate: string,
  generatedDueDate: string | undefined,
  generatedScenario: TaskEvalScenarioContext,
  availableAssignees: string,
) {
  return renderTaskEvalPromptTemplate(promptFile.outputGeneratorContextTemplate, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    scenario: generatedScenario.scenario,
    domain: generatedScenario.domain,
    category: generatedScenario.category,
    generatedDueDate: generatedDueDate ?? 'none',
    availableAssignees,
  })
}

export function expectedOutputPromptForEval(
  promptFile: TaskEvalPromptFile,
  currentDate: string,
  generatedDueDate: string | undefined,
  generatedScenario: TaskEvalScenarioContext,
  availableAssignees: string,
) {
  return [
    renderTaskEvalPromptTemplate(promptFile.outputGeneratorPrompt, {
      currentDate,
      currentWeekday: weekdayForEvalDate(currentDate),
      scenario: generatedScenario.scenario,
      domain: generatedScenario.domain,
      category: generatedScenario.category,
      generatedDueDate: generatedDueDate ?? 'none',
      availableAssignees,
    }),
    '',
    taskEvalOutputGeneratorContext(promptFile, currentDate, generatedDueDate, generatedScenario, availableAssignees),
  ].filter(Boolean).join('\n')
}

export function inputPromptForEval(promptFile: TaskEvalPromptFile, expectedOutput: TaskExtractionEvalExpectedOutput, currentDate: string, availableAssignees: string) {
  return [
    renderTaskEvalPromptTemplate(promptFile.inputGeneratorPrompt, {
      currentDate,
      currentWeekday: weekdayForEvalDate(currentDate),
      requiredDeadlinePhrase: expectedOutput.generatedDueDatePhrase ?? 'none',
      availableAssignees,
      generatedOutput: expectedOutput.output,
    }),
    '',
    taskEvalInputGeneratorContext(promptFile, expectedOutput, currentDate, availableAssignees),
  ].filter(Boolean).join('\n')
}

export function fillerPromptForEvalCase(promptFile: TaskEvalPromptFile, currentDate: string, segmentCount: number) {
  return renderTaskEvalPromptTemplate(promptFile.fillerPromptTemplate, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    segmentCount,
  })
}

export function taskEvalPromptSamplePairsBlock(template: string, pairs: TaskExtractionEvalPair[], limit: number) {
  const sample = pairs.slice(0, limit)
  if (sample.length === 0) return 'No eval pairs are available.'
  return sample.map((pair, index) => renderTaskEvalPromptTemplate(template, {
    pairNumber: index + 1,
    input: pair.input.trim(),
    output: pair.output.trim(),
  })).join('\n\n')
}

/**
 * `prompt` with its `### <title>` section's body replaced by `placeholder` (the blank lines
 * after it kept), or with that section appended when it is missing.
 */
function ensurePromptTemplateSection(prompt: string, title: string, placeholder: string) {
  const escapedTitle = escapeRegExp(title)
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- title is escaped before being interpolated into a section-heading matcher.
  const sectionPattern = new RegExp(`(^|\\n)(###\\s+${escapedTitle}[ \\t]*\\n)[\\s\\S]*?(\\s*)(?=\\n###\\s+|$)`, 'i')
  const replacement = (_match: string, prefix: string, header: string, trailing: string) => `${prefix}${header}${placeholder}${trailing}`
  if (sectionPattern.test(prompt)) return prompt.replace(sectionPattern, replacement)
  return [prompt.trim(), `### ${title}\n${placeholder}`].filter(Boolean).join('\n\n')
}

function removePromptTemplateSection(prompt: string, title: string) {
  const escapedTitle = escapeRegExp(title)
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- title is escaped before being interpolated into a section-heading matcher.
  const sectionPattern = new RegExp(`(^|\\n)###\\s+${escapedTitle}\\s*\\n[\\s\\S]*?(?=\\n(?:###\\s+|<discussion_input\\b)|$)`, 'i')
  return prompt.replace(sectionPattern, '$1').replace(/\n{3,}/g, '\n\n').trim()
}

/** The two sections every runtime eval prompt carries (EVAL-3, AGENTS.md "Eval System"). */
const runtimeContractSections = [
  ['Date Policy', '{{datePolicy}}'],
  ['People Context', '{{peopleToolContext}}'],
] as const

/**
 * The runtime contract with a `### Date Policy` and a `### People Context` section, each
 * holding its placeholder: a missing section is inserted before `<discussion_input>` (so the
 * input stays last), and a section without its placeholder gets it as its body, as
 * `ensurePromptTemplateSection` does on copy-back. A complete contract comes back unchanged.
 */
export function ensureRuntimeContractSections(runtimeContract: string) {
  return runtimeContractSections.reduce((contract, [title, placeholder]) => {
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- the title is a fixed section name, escaped.
    const section = new RegExp(`(^|\\n)(###\\s+${escapeRegExp(title)}[ \\t]*\\n)([\\s\\S]*?)(\\s*)(?=\\n###\\s+|\\n<discussion_input\\b|$)`, 'i')
    const match = section.exec(contract)
    if (match) {
      if (match[3]?.includes(placeholder)) return contract
      return contract.replace(section, (_whole, prefix: string, header: string, _body: string, trailing: string) => `${prefix}${header}${placeholder}${trailing}`)
    }
    const block = `### ${title}\n${placeholder}`
    const input = contract.search(/(^|\n)<discussion_input\b/u)
    if (input < 0) return [contract.trimEnd(), block].filter(Boolean).join('\n\n')
    const at = contract[input] === '\n' ? input + 1 : input
    return `${contract.slice(0, at)}${block}\n\n${contract.slice(at)}`
  }, runtimeContract)
}

function renderExtractionRuntimeContract(
  runtimeContract: string,
  extractorPrompt: string,
  values: TaskEvalPromptTemplateValues & { datePolicy: string; peopleToolContext: string },
) {
  let template = ensureRuntimeContractSections(runtimeContract)
  if (values.datePolicy.trim() && extractorPrompt.includes(values.datePolicy.trim())) {
    template = removePromptTemplateSection(template, 'Date Policy')
  }
  if (values.peopleToolContext.trim() && extractorPrompt.includes(values.peopleToolContext.trim())) {
    template = removePromptTemplateSection(template, 'People Context')
  }
  return renderTaskEvalPromptTemplate(template, {
    ...values,
    extractorPrompt,
  })
}

/**
 * A scored extractor prompt made reusable for the eval config: its `### Date Policy` and
 * `### People Context` sections become their placeholders (inserted when missing). Nothing
 * else is touched: never templateize by matching rendered date or weekday text, which would
 * also rewrite every rule that names that weekday (EVAL-3, AGENTS.md "Eval System").
 */
export function templateizeExtractorPromptForEvalConfig(prompt: string) {
  return runtimeContractSections
    .reduce((templateized, [title, placeholder]) => ensurePromptTemplateSection(templateized, title, placeholder), prompt.trim())
    .trim()
}

function renderReusableExtractorPrompt(prompt: string, evalConfig: TaskEvalConfigFile, input: string, currentDate: string, queryPeople: QueryPeopleForEval) {
  return renderTaskEvalPromptTemplate(prompt, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    datePolicy: evalConfig.datePolicy,
    peopleToolContext: taskEvalPeopleToolContext(evalConfig.peopleToolContextTemplate, queryPeople, input, currentDate),
    input,
  })
}

export function evalExtractionRuntimePrompt(evalConfig: TaskEvalConfigFile, prompt: string, input: string, currentDate: string, queryPeople: QueryPeopleForEval) {
  const extractorPrompt = renderReusableExtractorPrompt(prompt, evalConfig, input, currentDate, queryPeople)
  return renderExtractionRuntimeContract(evalConfig.runtimeContract, extractorPrompt, {
    currentDate,
    currentWeekday: weekdayForEvalDate(currentDate),
    datePolicy: evalConfig.datePolicy,
    peopleToolContext: taskEvalPeopleToolContext(evalConfig.peopleToolContextTemplate, queryPeople, input, currentDate),
    input,
  })
}
