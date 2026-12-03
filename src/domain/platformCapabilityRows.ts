/**
 * One capability table (APP-3): one file per OS, composed here. A missing row is an error.
 * The composer never substitutes another OS's row.
 */
import { load as loadYaml } from 'js-yaml'
import type { PlatformCapabilityRow } from './poutineRules'

export function composePlatformCapabilities(rawByPlatform: Record<string, string>): { platforms: Record<string, PlatformCapabilityRow> } {
  const platforms: Record<string, PlatformCapabilityRow> = {}
  for (const [name, raw] of Object.entries(rawByPlatform)) {
    const row = loadYaml(raw)
    if (!row || typeof row !== 'object') throw new Error(`capability file for ${name} is empty`)
    platforms[name] = row as PlatformCapabilityRow
  }
  return { platforms }
}

/** The named row, or an error when this OS has none. */
export function capabilityRow(platforms: Record<string, PlatformCapabilityRow>, name: string): PlatformCapabilityRow {
  const row = platforms[name]
  if (!row) throw new Error(`no capability row for ${name}`)
  return row
}
