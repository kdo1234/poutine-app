import vaultFormatContract from '../../shared/contracts/vault-format.json' with { type: 'json' }

/**
 * The vault-format gate for TypeScript (Y1). The contract is shared/contracts/vault-format.json
 * (imported, never copied); the Swift twin is VaultFormatGate.swift, which also gates every sync
 * merge. A build that cannot satisfy the vault's marker must not write the data it guards and
 * names the device to update. It refuses; nothing is converted.
 */
export const vaultFormatMarkerPath: string = vaultFormatContract.path
export const currentVaultFormat: string = vaultFormatContract.format

/** Object formats this build reads. The contract is the only list. */
export const understoodVaultFormats: readonly string[] = vaultFormatContract.understoodFormats

const understood = new Set<string>(understoodVaultFormats)

/** Numeric dotted-version comparison ("0.10.2" > "0.9.9"), as the Swift gate compares. */
export function compareAppVersions(left: string, right: string): number {
  const parts = (value: string) => value.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const a = parts(left)
  const b = parts(right)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  return 0
}

/** The gate's refusal, worded like VaultFormatUpdateRequired in Swift. */
function vaultFormatRefusalMessage(requirements: readonly string[], deviceName = 'this device'): string {
  return `Update Poutine on ${deviceName}. This vault needs a newer version (${requirements.join(', ')}).`
}

function markerRequirements(markerText: string, appVersion: string | undefined): string[] {
  let marker: unknown
  try {
    marker = JSON.parse(markerText)
  } catch {
    return [`unreadable ${vaultFormatMarkerPath}`]
  }
  if (!marker || typeof marker !== 'object') return [`unreadable ${vaultFormatMarkerPath}`]
  const { format, requiredFormats, minAppVersion } = marker as { format?: unknown; requiredFormats?: unknown; minAppVersion?: unknown }
  const unsupported: string[] = []
  if (format !== currentVaultFormat) unsupported.push(typeof format === 'string' ? format : 'unknown marker format')
  if (Array.isArray(requiredFormats)) {
    for (const required of requiredFormats) {
      if (typeof required === 'string' && !understood.has(required)) unsupported.push(required)
    }
  }
  if (typeof minAppVersion === 'string' && appVersion && compareAppVersions(appVersion, minAppVersion) < 0) unsupported.push(`app ${minAppVersion}`)
  return unsupported
}

/** The refusal when this build (at `appVersion`; unknown skips the minAppVersion check) cannot satisfy the vault marker; null when it can. */
export function vaultFormatRefusal(markerText: string, appVersion?: string): string | null {
  const unsupported = markerRequirements(markerText, appVersion)
  return unsupported.length ? vaultFormatRefusalMessage(unsupported) : null
}

/**
 * What opening a vault does with its marker (IN10, D8; cases in
 * shared/contracts/fixtures/vault-format-open-cases.json, run on both platforms):
 * - writable: no marker (the open stamps one) or one this build satisfies.
 * - read-only: an unknown or newer format, or a newer app floor. The vault mounts and every
 *   write throws; the banner says which format. Nothing is converted.
 * - refused: a vault or object format older than this build. The vault does not open; it is
 *   never read, mounted or converted (no compatibility).
 */
export type VaultOpenFormat =
  | { kind: 'writable' }
  | { kind: 'read-only'; formats: string[]; message: string }
  | { kind: 'refused'; message: string }

export const vaultOpenRefusedMessage = 'Made by an older Poutine; start a new vault.'

export function vaultOpenReadOnlyMessage(formats: readonly string[]): string {
  return `Saved by a different Poutine version (format ${formats.join(', ')}). Update Poutine.`
}

function versionedFormat(name: string): { family: string; version: number } | null {
  const match = /^(.+)\.v(\d+)$/u.exec(name)
  return match ? { family: match[1] ?? '', version: Number(match[2]) } : null
}

/** A format of a family this build writes, at a version below every one it reads. */
function isOlderFormat(name: string): boolean {
  const format = versionedFormat(name)
  if (!format) return false
  const known = [currentVaultFormat, ...understood].map(versionedFormat).filter((entry) => entry?.family === format.family)
  return known.length > 0 && known.every((entry) => format.version < (entry?.version ?? 0))
}

/** The open state of a vault whose marker text is `markerText` (null: no marker file). */
export function vaultOpenFormat(markerText: string | null, appVersion?: string): VaultOpenFormat {
  if (markerText === null) return { kind: 'writable' }
  const formats = markerRequirements(markerText, appVersion)
  if (formats.length === 0) return { kind: 'writable' }
  if (formats.some(isOlderFormat)) return { kind: 'refused', message: vaultOpenRefusedMessage }
  return { kind: 'read-only', formats, message: vaultOpenReadOnlyMessage(formats) }
}

/** The marker a writable vault without one gets at open: this build's format, nothing required. */
export function stampedVaultFormatMarkerText(): string {
  return `${JSON.stringify({ format: currentVaultFormat, requiredFormats: [] }, null, 2)}\n`
}
