/**
 * What a Settings -> Components row shows (COMPONENTS SPEC CMP2 step 1), from the
 * main-side row (electron/components/componentsHost.ts): the status words, the
 * installed / pinned versions, the sizes and the running state, and which rows
 * "Install selected" can take.
 */
import { formatByteSize } from '../domain/onDeviceModels'
import { componentStatuses, withRowInstallState, type ComponentRunningState, type ComponentStatus, type ComponentStatusReport } from '../domain/componentStatus'
import type { ComponentRow, ComponentsPaneStatus } from '../platform/componentPlatformTypes'

const shortVersion = (version: string) => (/^[0-9a-f]{40}$/u.test(version) ? version.slice(0, 7) : version)

export function componentStatusLabel(row: ComponentRow): string {
  if (row.queued) return 'Waiting to install'
  if (row.id === 'ollama-models') return 'Download and delete them in On-device models'
  const state = row.state
  switch (state.state) {
    case 'not-installed': return row.kind === 'external' ? 'Not found' : 'Not installed'
    case 'downloading': {
      const percent = state.progress.totalBytes ? Math.floor((state.progress.receivedBytes / state.progress.totalBytes) * 100) : 0
      return `Downloading ${percent}% (${formatByteSize(state.progress.receivedBytes)} of ${formatByteSize(state.progress.totalBytes)})`
    }
    case 'installed': return 'Installed'
    case 'update-available': return 'Update available'
    case 'failed': return state.code === 'cancelled' ? 'Cancelled' : 'Failed'
    case 'external': return 'Found'
    case 'system': return 'Managed by macOS'
    case 'builtin': return 'Built in'
    case 'unavailable-on-this-mac': return state.reason
  }
}

/** The failure reason a row shows under its status (not for a cancel). */
export function componentFailure(row: ComponentRow): string {
  return row.state.state === 'failed' && row.state.code !== 'cancelled' ? row.state.reason : ''
}

/** "1a2b3c4" or "1a2b3c4 → pinned 5d6e7f8". */
export function componentVersionText(row: ComponentRow): string {
  const installed = row.installedVersion ? shortVersion(row.installedVersion) : ''
  const pinned = row.pinnedVersion ? shortVersion(row.pinnedVersion) : ''
  if (installed && pinned && installed !== pinned) return `${installed} → pinned ${pinned}`
  return installed || (pinned ? `pinned ${pinned}` : '—')
}

/** "148 MB download · 149 MB on disk". */
export function componentSizeText(row: ComponentRow): string {
  const parts = [
    ...(row.downloadBytes !== undefined ? [`${formatByteSize(row.downloadBytes)} download`] : []),
    ...(row.diskBytes !== undefined ? [`${formatByteSize(row.diskBytes)} on disk`] : []),
  ]
  return parts.join(' · ') || '—'
}

const runningWords: Record<ComponentRunningState['state'], string> = {
  'not-set-up': 'Not set up',
  starting: 'Starting',
  running: 'Running',
  stopped: 'Stopped',
  unreachable: 'Unreachable',
}

/** "Running (model) · checked 10:42". */
export function componentRunningText(running: ComponentRunningState | undefined, formatTime: (iso: string) => string): string {
  if (!running) return '—'
  return `${runningWords[running.state]}${running.reason ? ` (${running.reason})` : ''} · checked ${formatTime(running.checkedAt)}`
}

const presentStates: ReadonlySet<ComponentRow['state']['state']> = new Set(['installed', 'update-available', 'external', 'system', 'builtin'])

/**
 * The component status list the pane shows (D7): main's part with the status,
 * the renderer's part (Ollama, sync) over it, and Not set up for a component
 * whose row is not installed and that is not running.
 */
export function paneComponentStatuses(status: ComponentsPaneStatus, renderer: ComponentStatusReport): ComponentStatus[] {
  const present = new Set(status.rows.filter((row) => presentStates.has(row.state.state)).map((row) => row.id))
  // A device with no MLX row (Windows, Linux) has no MLX chat server to report, so the status row is not listed.
  const offersMlx = status.rows.some((row) => row.id === 'mlx-lm')
  const listed = componentStatuses({ ...status.running, ...renderer }, status.checkedAt).filter((entry) => entry.id !== 'mlx' || offersMlx)
  return withRowInstallState(listed, (rowId) => present.has(rowId))
}

/** Rows "Install selected" can take: Install or Update offered and not already queued. */
export function installableComponentIds(status: ComponentsPaneStatus | null): string[] {
  return (status?.rows ?? []).filter((row) => row.actions.install || row.actions.update).map((row) => row.id)
}

export function selectedDownloadBytes(status: ComponentsPaneStatus | null, selected: ReadonlySet<string>): number {
  return (status?.rows ?? []).filter((row) => selected.has(row.id)).reduce((sum, row) => sum + (row.downloadBytes ?? 0), 0)
}
