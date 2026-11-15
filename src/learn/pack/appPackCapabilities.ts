/**
 * What this app provides to packs (docs/learn/pack-contract.md §2): the visual ids it can draw and the
 * Python names its kernel supports. Compared against each pack's `manifest.requires`.
 */
import supportedApi from '../kernel/supportedApi.generated.json' with { type: 'json' }
import { pythonApiNames, type AppPackCapabilities } from '../domain/packContract.ts'
import { BESPOKE_IDS, PRIMITIVES } from '../viz/spec.ts'

let cached: AppPackCapabilities | null = null

export function appPackCapabilities(): AppPackCapabilities {
  cached ??= {
    viz: new Set<string>([...PRIMITIVES, ...BESPOKE_IDS]),
    pythonApi: pythonApiNames(supportedApi),
  }
  return cached
}
