/**
 * FR82: which saved file a not-yet-saved clone came from, so its first save starts from that
 * file's unknown keys and comments (`SaveObjectRequest.unknownFromPath`). Keyed by vault and
 * clone id; an entry outlives a failed save and is dropped once the clone's file exists.
 */
const sources = new Map<string, string>()

const key = (vaultId: string, cloneId: string) => `${vaultId}\u0000${cloneId}`

export function rememberCloneSource(vaultId: string, cloneId: string, sourcePath: string): void {
  sources.set(key(vaultId, cloneId), sourcePath)
}

export function cloneSourcePath(vaultId: string, cloneId: string): string | undefined {
  return sources.get(key(vaultId, cloneId))
}

export function forgetCloneSource(vaultId: string, cloneId: string): void {
  sources.delete(key(vaultId, cloneId))
}
