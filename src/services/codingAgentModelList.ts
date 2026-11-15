/** The models an agent's CLI lists, for the chat's agent pill, through main (electron/codingAgentModelCatalog.ts). */
import type { CodingAgentModelListResult } from '../domain/codingAgentModels'
import type { CodingAgentId } from '../domain/codingAgentHarness'
import { platformMethod } from '../platform/platformApi'

/** A host without the coding-agent bridge lists nothing: the pill offers the static catalog only. */
export async function listCodingAgentModels(id: CodingAgentId): Promise<CodingAgentModelListResult> {
  const list = platformMethod('codingAgentListModels')
  if (!list) return { ok: true, models: [] }
  return list(id)
}
