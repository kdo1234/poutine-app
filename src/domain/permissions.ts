/**
 * The OS permissions Poutine asks for (Z13), one wording owner for every one of them. A denial
 * is tagged with the code `permission-<kind>` wherever it starts: the web request owner
 * (`src/platform/permissionRequests.ts`), the iOS one (`PermissionRequests.swift`) and the LAN
 * engine's Local Network event. The notify owner shows it as one notice per kind with an
 * "Open Settings" action (`permissionDeniedNotice` in appNotices.ts, published by
 * `publishPermissionDenied`), resolved once the permission is back.
 */
import { permissionWords } from './permissionWords.generated'

export const permissionKinds = ['microphone', 'speech', 'camera', 'biometrics', 'local-network', 'bluetooth', 'notifications', 'location'] as const

export type PermissionKind = (typeof permissionKinds)[number]

/** Whose Settings the words point at: iOS's Settings app (Poutine's own page) or macOS's System Settings. */
export type PermissionPlatform = 'ios' | 'mac'

// The words live in shared/permission-words.json, which the Swift owner (swift/PoutinePermissionWords) reads too.
const { iosMessage, macMessage, capture, kinds } = permissionWords satisfies { kinds: Record<PermissionKind, unknown> }

/** What a denied `kind` says: which permission is off, and where to turn it on. */
export function permissionName(kind: PermissionKind) {
  return kinds[kind].name
}

export function permissionDeniedMessage(kind: PermissionKind, platform: PermissionPlatform) {
  const { name, use, macPane } = kinds[kind]
  return (platform === 'ios' ? iosMessage : macMessage).replaceAll('{name}', name).replaceAll('{use}', use).replaceAll('{macPane}', macPane)
}

function permissionErrorCode(kind: PermissionKind) {
  return `permission-${kind}`
}

/** The error a denied request throws: the owner's words, tagged with its code. */
export function permissionDeniedError(kind: PermissionKind, platform: PermissionPlatform) {
  return Object.assign(new Error(permissionDeniedMessage(kind, platform)), { code: permissionErrorCode(kind) })
}

function isPermissionKind(value: string): value is PermissionKind {
  return (permissionKinds as readonly string[]).includes(value)
}

/** The permission a code names (`permission-<kind>`), else null. */
export function permissionKindFromCode(code: unknown): PermissionKind | null {
  if (typeof code !== 'string' || !code.startsWith('permission-')) return null
  const kind = code.slice('permission-'.length)
  return isPermissionKind(kind) ? kind : null
}

/** The permission an error says is denied (a native rejection's or a request owner's `code`), else null. */
export function permissionKindFromError(error: unknown): PermissionKind | null {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined
  return permissionKindFromCode(code)
}

/** The code of a capture that could not be saved for want of storage. */
const captureOutOfSpaceCode = 'out-of-space'

/** What a stored capture failure's code says (`permission-<kind>`, `out-of-space`), else null for the stored text to speak. */
export function captureFailureMessage(code: unknown): string | null {
  if (code === captureOutOfSpaceCode) return capture.outOfSpace
  const denied = permissionKindFromCode(code)
  if (!denied) return null
  const message = permissionDeniedMessage(denied, 'ios')
  return denied === 'microphone' ? `${message} ${capture.typeInstead}` : message
}
