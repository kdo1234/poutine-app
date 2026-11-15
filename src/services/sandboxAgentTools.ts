/**
 * The sandboxed-agent tool allowlist, loaded from THE shared manifest
 * (shared/contracts/sandbox-agent-tools.json). The broker allowlists bridge
 * methods from it, the host sends the model-visible tool definitions to the
 * Python sidecar in the task spec, and parity tests on both sides
 * (src/services/sandboxAgentTools.test.ts, sandbox/tests/test_tools.py) keep
 * the TS dispatch and the Python implementations in step with it.
 */
import manifest from '../../shared/contracts/sandbox-agent-tools.json' with { type: 'json' }

type SandboxToolAccess = 'read' | 'write' | 'compute'
type SandboxToolLocation = 'bridge' | 'sidecar'

export type SandboxToolDefinition = {
  name: string
  access: SandboxToolAccess
  runsIn: SandboxToolLocation
  description: string
  inputSchema: Record<string, unknown> & { type: 'object' }
}

type JsonRecord = Record<string, unknown>

/** Inlines `$include` property groups so model-facing schemas do not carry manifest references. */
function expandSandboxInputSchema(schema: JsonRecord, defs: JsonRecord): JsonRecord & { type: 'object' } {
  const properties = schema.properties
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    return schema as JsonRecord & { type: 'object' }
  }
  const props = { ...(properties as JsonRecord) }
  const include = props.$include
  if (typeof include !== 'string') return schema as JsonRecord & { type: 'object' }
  delete props.$include
  const block = defs[include]
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    throw new Error(`sandbox-agent-tools.json $include "${include}" is missing.`)
  }
  return { ...schema, properties: { ...props, ...(block as JsonRecord) } } as unknown as JsonRecord & { type: 'object' }
}

const manifestDefs = ((manifest as { $defs?: JsonRecord }).$defs ?? {})

export const sandboxAgentTools: readonly SandboxToolDefinition[] = manifest.tools.map((tool) => ({
  ...tool,
  inputSchema: expandSandboxInputSchema(tool.inputSchema as JsonRecord, manifestDefs),
})) as SandboxToolDefinition[]

/** Tools the app serves over the bridge (everything but sidecar compute). */
export const sandboxBridgeToolNames: readonly string[] = sandboxAgentTools
  .filter((tool) => tool.runsIn === 'bridge')
  .map((tool) => tool.name)

/** Internal bridge methods the sidecar uses that are not model tools. */
export const sandboxInternalBridgeMethods: readonly string[] = manifest.bridgeMethods
