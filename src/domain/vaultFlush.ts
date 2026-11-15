/**
 * A backup, export, or restore continues only when both flushes report success.
 * A missing result is a failure: nothing is written (DS5 issue 3).
 */

export type VaultFlushReport = { ok: boolean; reason?: string } | void

/** True only for a renderer flush that wrote every edit. A missing report is a failure. */
export function rendererFlushSucceeded(report: unknown): boolean {
  if (!report || typeof report !== 'object') return false
  const value = report as { unsavablePanelIds?: unknown; failedWrites?: unknown }
  if (!Array.isArray(value.unsavablePanelIds) || typeof value.failedWrites !== 'number') return false
  return value.unsavablePanelIds.length === 0 && value.failedWrites === 0
}

export async function requireVaultFlush(
  flushRenderer: (reason: string) => Promise<VaultFlushReport>,
  flushGit: () => Promise<VaultFlushReport>,
  reason: string,
): Promise<void> {
  const restoring = reason.startsWith('restore')
  const when = restoring ? 'before restore' : 'before continuing'
  const kept = restoring ? 'Nothing was replaced.' : 'Nothing was written.'
  const renderer = await flushRenderer(reason)
  if (renderer?.ok !== true) {
    throw new Error(renderer?.reason?.trim() || `Unsaved changes were not saved ${when}. ${kept}`)
  }
  const committed = await flushGit()
  if (committed?.ok !== true) {
    throw new Error(committed?.reason?.trim() || `Pending vault changes were not committed ${when}. ${kept}`)
  }
}
