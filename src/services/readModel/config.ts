import { kindFacts, recordFacts } from '../../domain/kindData'
import { objectKinds } from '../../domain/objectKindConfig'
import type { ObjectKind } from '../../domain/types'
import type { SqliteReadModelKindConfig } from './types'

// Each object kind's config block is rendered from its descriptor
// (kinds/<kind>.kind.toml) by scripts/generate-kinds.mjs; edit the descriptor.
// Chat (not an object kind) comes from kinds/chat.record.toml.

function kindReadModelView(kind: ObjectKind): SqliteReadModelKindConfig {
  return (kindFacts as Record<ObjectKind, { readModel: SqliteReadModelKindConfig }>)[kind].readModel
}

function recordReadModelView(name: 'chat'): SqliteReadModelKindConfig {
  return (recordFacts as Record<'chat', { readModel: SqliteReadModelKindConfig }>)[name].readModel
}

export const taskReadModelConfig = kindReadModelView('task')
export const noteReadModelConfig = kindReadModelView('note')
export const projectReadModelConfig = kindReadModelView('project')
export const personReadModelConfig = kindReadModelView('person')
export const transcriptReadModelConfig = kindReadModelView('transcript')
export const sourceReadModelConfig = kindReadModelView('source')
export const paperReadModelConfig = kindReadModelView('paper')
export const routineReadModelConfig = kindReadModelView('routine')
export const reportReadModelConfig = kindReadModelView('report')
export const cardReadModelConfig = kindReadModelView('card')
export const studyReadModelConfig = kindReadModelView('study')
export const teamReadModelConfig = kindReadModelView('team')
export const learndayReadModelConfig = kindReadModelView('learnday')
export const learnpackReadModelConfig = kindReadModelView('learnpack')

/** Every object kind's config in the kinds' order, then chat (not an object kind). That order is the schema text's. */
export const readModelKindConfigs = [
  ...objectKinds.map((kind) => kindReadModelView(kind)),
  recordReadModelView('chat'),
] satisfies SqliteReadModelKindConfig[]

const resolvedReadModelConfigs = new Map<SqliteReadModelKindConfig['kind'], SqliteReadModelKindConfig>(
  readModelKindConfigs.map((config) => [config.kind, config]),
)

export function readModelConfigForKind(kind: SqliteReadModelKindConfig['kind']) {
  return resolvedReadModelConfigs.get(kind)
}
