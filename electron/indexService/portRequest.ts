import type { IndexPortRequest } from '../../src/services/deviceIndex/protocol'
import { isRecord } from '../../src/domain/unknownText'

/**
 * A window's message on its index-service port, checked before anything reads a field of it
 * (SEC-1): the renderer is untrusted, and one malformed message must never throw inside the
 * service, where it would end the utility process for every window. `id`: the request id to
 * answer the refusal to, when the message carried a usable one.
 */
export type ParsedPortRequest =
  | { ok: true; request: IndexPortRequest }
  | { ok: false; id: number | null; reason: string }

const storeKinds = new Set(['log-usage', 'embeddings-upsert', 'embeddings-prune', 'embeddings-clear'])

function requestId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function isScope(value: unknown): value is string | string[] {
  return typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'))
}

export function parsePortRequest(message: unknown): ParsedPortRequest {
  if (!isRecord(message) || typeof message.type !== 'string') return { ok: false, id: null, reason: 'not a request' }
  const id = requestId(message.id)
  switch (message.type) {
    case 'read':
      if (id === null) return { ok: false, id: null, reason: 'read without an id' }
      if (typeof message.op !== 'string' || !message.op) return { ok: false, id, reason: 'read without an op' }
      if (!isScope(message.scope)) return { ok: false, id, reason: 'read scope is not a vault id or a list of them' }
      if (message.supersedes !== undefined && typeof message.supersedes !== 'string') return { ok: false, id, reason: 'read supersedes is not a string' }
      return { ok: true, request: { type: 'read', id, op: message.op, args: message.args, scope: message.scope, ...(message.supersedes !== undefined ? { supersedes: message.supersedes } : {}) } }
    case 'store': {
      if (id === null) return { ok: false, id: null, reason: 'store without an id' }
      const command = message.command
      if (!isRecord(command) || typeof command.kind !== 'string' || !storeKinds.has(command.kind)) return { ok: false, id, reason: 'unknown store command' }
      if (typeof command.vaultId !== 'string' || !command.vaultId) return { ok: false, id, reason: 'store command without a vault id' }
      return { ok: true, request: { type: 'store', id, command: command as Extract<IndexPortRequest, { type: 'store' }>['command'] } }
    }
    case 'cancel':
      return id === null ? { ok: false, id: null, reason: 'cancel without an id' } : { ok: true, request: { type: 'cancel', id } }
    case 'subscribe':
    case 'unsubscribe':
      return { ok: true, request: { type: message.type } }
    default:
      return { ok: false, id, reason: 'unknown request type' }
  }
}
