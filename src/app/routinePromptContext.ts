import type { ReadModelReader } from '../services/readModel/client/types'
import type { RoutineRecord } from '../domain/types'
import { routineReads } from '../domain/routineReads'
import type { RoutineRunContext } from '../services/routineService'
import { buildRoutineReadsContext } from './routineReadsContext'
import { loadRoutineLastRunAt } from './routineReadModel'

/**
 * The context of one routine run, from the run's own vault and the routine's Reads scopes only
 * (R22b): the workspace section holds what the scopes read, by name; the people section lists
 * the people those items name, when the routine reads People referenced. The whole people
 * roster is never sent, and neither is a fixed briefing.
 */
export async function routineRunContext(reader: ReadModelReader, routine: Pick<RoutineRecord, 'id' | 'reads'>, today: string): Promise<RoutineRunContext> {
  const scopes = routineReads(routine)
  const since = scopes.includes('notesSinceLastRun') ? await loadRoutineLastRunAt(reader, routine.id) : undefined
  const { people, ...workspace } = await buildRoutineReadsContext(reader, { scopes, today, ...(since ? { since } : {}) })
  return {
    workspaceContext: JSON.stringify(workspace, null, 2),
    ...(people && people.length > 0 ? { peopleContext: people.map((name) => `- ${name}`).join('\n') } : {}),
  }
}
