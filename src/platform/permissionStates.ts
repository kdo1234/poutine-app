import type { PermissionKind } from '../domain/permissions'

/** What Settings shows for a permission (Z13): `unknown` where this host cannot say. */
export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unknown'

/** The permissions the web layer can read without asking. Reading never prompts; asking stays in permissionRequests.ts. */
export const readablePermissionKinds = ['notifications', 'microphone'] as const satisfies readonly PermissionKind[]
export type ReadablePermissionKind = (typeof readablePermissionKinds)[number]

function stateFromQuery(state: string): PermissionState {
  return state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'unknown'
}

export async function readPermissionState(kind: ReadablePermissionKind): Promise<PermissionState> {
  try {
    if (kind === 'notifications' && typeof Notification !== 'undefined') return Notification.permission === 'default' ? 'prompt' : stateFromQuery(Notification.permission)
    if (kind === 'microphone' && navigator.permissions?.query) return stateFromQuery((await navigator.permissions.query({ name: 'microphone' })).state)
  } catch {
    // best-effort: A host that rejects the query cannot say.
  }
  return 'unknown'
}
