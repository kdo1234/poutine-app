import { remoteModelReadinessError } from '../domain/modelAvailability'
import type { ModelConfig } from '../domain/types'
import { platformApi } from '../platform/platformApi'
import { apiKeyStatus } from './apiKeys'

/**
 * The setup step a send to this remote model needs first (its API key, or a Mac app for the coding
 * agents), '' when it can go. A local model, or one whose state cannot be read here, is ready.
 */
export async function remoteModelSetupError(model: ModelConfig): Promise<string> {
  const api = platformApi()
  return remoteModelReadinessError(model, {
    // best-effort: key status that cannot be read leaves the setup check with no keys
    providerKeys: await apiKeyStatus().catch(() => ({})),
    // No bridge object at all (a plain browser, a test) is unknown, not missing.
    codingAgentsAvailable: !api || Boolean(api.codingAgentStart && api.onCodingAgentEvent),
  })
}
