import {
  slashCommandConfigs,
  slashCommandParameters,
  type SlashCommandParameterConfig,
  type SupportedSlashCommandName,
} from './slashCommandConfig'
import { dropSpaceBefore } from './textSpans.ts'

export type SlashCommand =
  | { name: SupportedSlashCommandName; args: string }
  | { name: 'chat'; args: string }
  | { name: 'unknown'; args: string; rawName: string }

export interface SlashCommandDefinition {
  name: SupportedSlashCommandName
  signature: string
  description: string
}

export const slashCommandDefinitions: SlashCommandDefinition[] = slashCommandConfigs.map(({ name, signature, description }) => ({ name, signature, description }))

export function parseSlashCommand(input: string): SlashCommand {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return { name: 'chat', args: input }
  const rawName = /^\/([a-z-]+)/.exec(trimmed)?.[1] ?? ''
  const rest = rawName ? trimmed.slice(1 + rawName.length) : ''
  const args = rest.trimStart()
  if (slashCommandConfigs.some((definition) => definition.name === rawName)) return { name: rawName as SupportedSlashCommandName, args }
  return { name: 'unknown', rawName, args }
}

export interface ParsedSlashArgs {
  args: Record<string, string>
  error?: string
}

export function parseSlashArgsResult(args: string, commandName?: SlashCommand['name']): ParsedSlashArgs {
  const output: Record<string, string> = {}
  const matches = slashArgMatches(args, commandName)
  const firstError = matches.find((match) => match.error)?.error
  if (firstError) return { args: output, error: firstError }
  let title = args
  for (const match of matches) {
    if (!match.key) continue
    const value = canonicalArgValue(match.parameter, match.value.trim())
    if ('error' in value) return { args: output, error: value.error }
    output[match.key] = value.value
  }
  for (const match of [...matches].reverse()) {
    title = `${title.slice(0, match.start)} ${title.slice(match.end)}`.trim()
  }
  if (title) output.title = output.title ?? title
  return { args: output }
}

export function parseSlashArgs(args: string, commandName?: SlashCommand['name']) {
  return parseSlashArgsResult(args, commandName).args
}

/** @names that start a token. The @ inside an email address is not a mention. */
export function slashMentionNames(text: string): string[] {
  return Array.from(text.matchAll(/(?:^|\s)@([\w-]+)/g), (match) => match[1] ?? '').filter((name) => name.length > 0)
}

/** /task title. @mentions come off. The word urgent stays in the title. */
export function taskSlashTitle(title: string): string {
  return dropSpaceBefore(title, /@[\w-]+/g, { requireSpace: true }).trim()
}

interface SlashArgMatch {
  key: string
  parameter: SlashCommandParameterConfig
  value: string
  start: number
  end: number
  error?: undefined
}

interface SlashArgErrorMatch {
  key?: undefined
  parameter?: undefined
  value: string
  start: number
  end: number
  error: string
}

type SlashArgMatchResult = SlashArgMatch | SlashArgErrorMatch

interface SlashArgStart {
  key?: string
  parameter?: SlashCommandParameterConfig
  start: number
  valueStart: number
  error?: string
}

function slashArgMatches(args: string, commandName?: SlashCommand['name']): SlashArgMatchResult[] {
  const starts = [...args.matchAll(/(^|\s)([A-Za-z]\w*)(?::(?=\S)|\s*=\s*(?=\S))/g)].map((match): SlashArgStart => {
    const rawKey = match[2] ?? ''
    const leading = match[1]?.length ?? 0
    const start = (match.index ?? 0) + leading
    const valueStart = (match.index ?? 0) + match[0].length
    const resolved = canonicalArgParameter(rawKey, commandName)
    if ('error' in resolved) return { start, valueStart, error: resolved.error }
    return { key: resolved.parameter.name, parameter: resolved.parameter, start, valueStart }
  })

  return starts.map((match, index) => {
    const valueEnd = starts[index + 1]?.start ?? args.length
    const rawValue = args.slice(match.valueStart, valueEnd).trim()
    const value = unquoteSlashArgValue(rawValue)
    if (match.error) return { value, start: match.start, end: valueEnd, error: match.error }
    return {
      key: match.key,
      parameter: match.parameter,
      value,
      start: match.start,
      end: valueEnd,
    } as SlashArgMatch
  })
}

function unquoteSlashArgValue(value: string) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1)
  return value
}

function canonicalArgParameter(rawKey: string, commandName?: SlashCommand['name']): { parameter: SlashCommandParameterConfig; error?: undefined } | { parameter?: undefined; error: string } {
  const normalized = rawKey.toLowerCase()
  const parameters = commandName ? slashCommandParameters(commandName) : []
  if (parameters.length === 0) return { error: `/${commandName ?? ''} does not accept named parameters.` }
  const matches = parameters.filter((parameter) => parameter.name.toLowerCase().startsWith(normalized))
  const [only] = matches
  if (matches.length === 1 && only) return { parameter: only }
  if (matches.length > 1) return { error: `Ambiguous /${commandName} parameter "${rawKey}". Use one of: ${matches.map((match) => match.name).join(', ')}.` }
  return { error: `Unknown /${commandName} parameter "${rawKey}".` }
}

function canonicalArgValue(parameter: SlashCommandParameterConfig | undefined, value: string): { value: string; error?: undefined } | { value?: undefined; error: string } {
  if (!parameter) return { value }
  if (parameter.enumValues) {
    const enumValue = prefixMatch(value.toLowerCase(), parameter.enumValues)
    if (enumValue.error) return { error: `Ambiguous value "${value}" for ${parameter.name}. Use one of: ${enumValue.matches.join(', ')}.` }
    if (enumValue.value) return { value: enumValue.value }
    return { error: `Invalid value "${value}" for ${parameter.name}. Use one of: ${parameter.enumValues.join(', ')}.` }
  }
  if (parameter.boolean) {
    const booleanValue = prefixMatch(value.toLowerCase(), ['true', 'false'])
    if (booleanValue.error) return { error: `Ambiguous value "${value}" for ${parameter.name}. Use true or false.` }
    if (booleanValue.value) return { value: booleanValue.value }
    return { error: `Invalid value "${value}" for ${parameter.name}. Use true or false.` }
  }
  return { value }
}

function prefixMatch(value: string, options: readonly string[]) {
  const matches = options.filter((option) => option.toLowerCase().startsWith(value))
  if (matches.length === 1) return { value: matches[0] }
  if (matches.length > 1) return { error: true as const, matches }
  return { value: '' }
}
