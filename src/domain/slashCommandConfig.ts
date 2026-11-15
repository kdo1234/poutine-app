import { objectSchemas } from './objectSchemas'
import type { ObjectKind } from './types'

type SlashCommandParameterKind = 'field' | 'resolver' | 'control'

export interface SlashCommandParameterConfig {
  name: string
  kind: SlashCommandParameterKind
  field?: string
  enumValues?: readonly string[]
  boolean?: boolean
  description?: string
}

export interface SlashCommandConfig {
  name: string
  signature: string
  description: string
  parameters?: readonly SlashCommandParameterConfig[]
}

function enumValuesFor(kind: ObjectKind, fieldName: string) {
  return objectSchemas[kind].fields.find((field) => field.key === fieldName)?.enumValues ?? []
}

export const slashCommandConfigs = [
  {
    name: 'task',
    signature: '/task title:<text> status:<new|open|done> assignees:<names> dueDate:<yyyy-mm-dd|today|tomorrow|this week|weekday> urgent:<true|false> project:<name> parentTaskId:<task>',
    description: 'Create a task using the task schema.',
    parameters: [
      { name: 'title', kind: 'field', field: 'name' },
      { name: 'status', kind: 'field', field: 'status', enumValues: enumValuesFor('task', 'status') },
      { name: 'assignees', kind: 'resolver', field: 'assignees' },
      { name: 'dueDate', kind: 'field', field: 'dueDate' },
      { name: 'urgent', kind: 'field', field: 'urgent', boolean: true },
      { name: 'project', kind: 'resolver', field: 'projectId' },
      { name: 'parentTaskId', kind: 'resolver', field: 'parentTaskId' },
    ],
  },
  {
    name: 'note',
    signature: '/note body:<text> project:<name> sourceChatId:<chat_id> task:<task> people:<people>',
    description: 'Create a note using the note schema.',
    parameters: [
      { name: 'body', kind: 'field', field: 'body' },
      { name: 'project', kind: 'resolver', field: 'projectId' },
      { name: 'sourceChatId', kind: 'field', field: 'sourceChatId' },
      { name: 'task', kind: 'resolver', field: 'taskId' },
      { name: 'people', kind: 'resolver', field: 'people' },
    ],
  },
  {
    name: 'person',
    signature: '/person firstName:<first> lastName:<last>',
    description: 'Create or open a person using the person schema.',
    parameters: [
      { name: 'firstName', kind: 'field', field: 'firstName' },
      { name: 'lastName', kind: 'field', field: 'lastName' },
    ],
  },
  {
    name: 'project',
    signature: '/project name:<name> description:<text> owner:<person> members:<names> parentProjectId:<project>',
    description: 'Create or open a project using the project schema.',
    parameters: [
      { name: 'name', kind: 'field', field: 'name' },
      { name: 'description', kind: 'field', field: 'description' },
      { name: 'owner', kind: 'resolver', field: 'ownerId' },
      { name: 'members', kind: 'resolver', field: 'members' },
      { name: 'parentProjectId', kind: 'resolver', field: 'parentProjectId' },
    ],
  },
  {
    name: 'context',
    signature: '/context person:<person> project:<project> task:<task> note:<note> transcript:<transcript> paper:<paper> source:<source> chat:<chat> clear:<true|false>',
    description: 'Set the current chat object context.',
    parameters: [
      { name: 'person', kind: 'resolver', field: 'person' },
      { name: 'project', kind: 'resolver', field: 'project' },
      { name: 'task', kind: 'resolver', field: 'task' },
      { name: 'note', kind: 'resolver', field: 'note' },
      { name: 'transcript', kind: 'resolver', field: 'transcript' },
      { name: 'paper', kind: 'resolver', field: 'paper' },
      { name: 'source', kind: 'resolver', field: 'source' },
      { name: 'chat', kind: 'resolver', field: 'chat' },
      { name: 'clear', kind: 'control', boolean: true },
    ],
  },
  { name: 'search', signature: '/search <query>', description: 'Search the vault.' },
  { name: 'model', signature: '/model <provider:model>', description: 'Switch the selected model.' },
  { name: 'extract', signature: '/extract <text>', description: 'Switch to task extraction mode or extract tasks from text once.' },
] as const satisfies readonly SlashCommandConfig[]

export type SupportedSlashCommandName = typeof slashCommandConfigs[number]['name']

const slashCommandConfigByName = new Map<string, SlashCommandConfig>(slashCommandConfigs.map((command) => [command.name, command]))

function slashCommandConfig(name: string) {
  return slashCommandConfigByName.get(name)
}

export function slashCommandParameters(name: string) {
  return slashCommandConfig(name)?.parameters ?? []
}
