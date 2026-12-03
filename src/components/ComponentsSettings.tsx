import { useEffect } from 'react'
import { InlineNotice } from './InlineNotice'
import { Download, FolderOpen, ShieldCheck, Trash2, X } from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { componentRowElementId } from '../app/componentRowLinks'
import {
  componentFailure,
  componentRunningText,
  componentSizeText,
  componentStatusLabel,
  componentVersionText,
  installableComponentIds,
  paneComponentStatuses,
  selectedDownloadBytes,
} from '../app/componentRowModel'
import { useComponentsPane } from '../app/useComponentsPane'
import { cx } from '../app/uiText'
import { formatLocalMessageTimestamp } from '../domain/dateDisplay'
import { useVaultSyncStatus } from '../app/syncStatusStore'
import { isIPadDeviceClass, isMacDeviceClass, isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { isWindowsDeviceClass, type DeviceClass } from '../domain/deviceClass'
import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { ollamaRunningState, rowRunningState, syncRunningState, type ComponentStatus } from '../domain/componentStatus'
import { formatByteSize } from '../domain/onDeviceModels'
import type { ComponentGroup, ComponentRow } from '../platform/componentPlatformTypes'
import type { OllamaModelInventory } from '../services/ai'
import { ComponentSourcesSettings } from './ComponentSourcesSettings'
import { CheckboxInput, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'

function appleDevice(deviceClass: DeviceClass) {
  return isMacDeviceClass(deviceClass) || isIPadDeviceClass(deviceClass) || isPhoneDeviceClass(deviceClass)
}

/** MLX rows stay hidden where mlx is off. Apple Speech is an Apple system row. */
function componentRowShown(row: ComponentRow, deviceClass: DeviceClass, mlx: boolean) {
  if (row.state.state === 'unavailable-on-this-mac') return false
  if (!mlx && row.id.startsWith('mlx')) return false
  if (!appleDevice(deviceClass) && row.id === 'apple-speech') return false
  return true
}

const groupTitles: Record<ComponentGroup, string> = {
  runtimes: 'Runtimes Poutine installs',
  weights: 'Model weights Poutine installs',
  external: 'Installed by you',
  system: 'macOS and built in',
}

const formatTime = (iso: string) => formatLocalMessageTimestamp(new Date(iso))

function RowActions({ row, pane }: { row: ComponentRow; pane: ReturnType<typeof useComponentsPane> }) {
  const revealLabel = isWindowsDeviceClass(useDeviceClass()) ? 'Show in Explorer' : 'Show in Finder'
  const reinstall = row.verified?.ok === false
  return (
    <div className="settings-action-list components-row-actions">
      {row.actions.install ? (
        <TextButton icon={<Download size={14} aria-hidden="true" />} onClick={() => void pane.install(row.id)}>{reinstall ? 'Reinstall' : 'Install'}</TextButton>
      ) : null}
      {row.actions.update ? <TextButton icon={<Download size={14} aria-hidden="true" />} onClick={() => void pane.install(row.id)}>Update</TextButton> : null}
      {row.actions.cancel ? <TextButton variant="subtle" icon={<X size={14} aria-hidden="true" />} onClick={() => pane.cancel(row.id)}>Cancel</TextButton> : null}
      {row.actions.verify ? <TextButton variant="subtle" icon={<ShieldCheck size={14} aria-hidden="true" />} onClick={() => void pane.verify(row.id)}>Verify</TextButton> : null}
      {row.actions.checkAgain ? <TextButton variant="subtle" icon={<RefreshActionIcon size={14} aria-hidden="true" />} onClick={pane.checkAgain}>Check again</TextButton> : null}
      {row.actions.showInFinder ? <TextButton variant="subtle" icon={<FolderOpen size={14} aria-hidden="true" />} onClick={() => void pane.showInFinder(row.id)}>{revealLabel}</TextButton> : null}
      {row.actions.remove ? <TextButton variant="subtle" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => void pane.remove(row)}>Remove</TextButton> : null}
    </div>
  )
}

/** The component status model (D7, OB10): one row per optional component with its state and last check. */
function ComponentStatusTable({ statuses }: { statuses: readonly ComponentStatus[] }) {
  return (
    <div className="component-status" role="group" aria-labelledby="settings-component-status-heading">
      <div className="settings-section-header">
        <h3 id="settings-component-status-heading">Status</h3>
      </div>
      <small className="settings-muted">What each optional service is doing. One being down never stops Poutine from starting.</small>
      <table className="components-table">
        <caption className="sr-only">Component status</caption>
        <thead>
          <tr>
            <th scope="col">Service</th>
            <th scope="col">Running</th>
          </tr>
        </thead>
        <tbody>
          {statuses.map((status) => (
            <tr key={status.id} className="components-row" data-component-status={status.running.state}>
              <th scope="row" className="components-row-name">
                <strong>{status.label}</strong>
                <small className="settings-muted">{status.purpose}</small>
              </th>
              <td><span className="components-row-status">{componentRunningText(status.running, formatTime)}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Settings → Components (COMPONENTS SPEC CMP2; docs/ui-component-strategy.md
 * "Settings → Components"): one table of every optional component — status,
 * installed and pinned version, source, download size and size on disk, running
 * state — with per-row Install / Update / Remove / Cancel / Verify / Show in
 * Finder, checkboxes and "Install selected" (one queue, free-space check first,
 * Cancel all), read-only rows for what you install yourself (with how), and the
 * Download sources below. Desktop only; renders nothing without the bridge.
 */
export function ComponentsSettings({ ollamaInventory, vaultPath }: { ollamaInventory: OllamaModelInventory | null; vaultPath: string }) {
  const pane = useComponentsPane()
  const deviceClass = useDeviceClass()
  const windows = isWindowsDeviceClass(deviceClass)
  const mlx = generatedPlatformCapabilities(deviceClass).mlx
  const { status, focusId, clearFocus } = pane
  const syncStatus = useVaultSyncStatus(vaultPath)

  useEffect(() => {
    if (!focusId || !status) return
    const element = document.getElementById(componentRowElementId(focusId))
    if (element) {
      element.scrollIntoView?.({ block: 'center' })
      element.querySelector<HTMLElement>('input, button')?.focus()
    }
    clearFocus()
  }, [focusId, status, clearFocus])

  if (!pane.available || !status) return null

  const ollama = ollamaRunningState(ollamaInventory)
  const sync = syncRunningState(syncStatus)
  const statuses = paneComponentStatuses(status, { ...(ollama ? { ollama } : {}), ...(sync ? { sync } : {}) })

  const visible = status.rows.filter((row) => componentRowShown(row, deviceClass, mlx))
  const hidden = mlx ? status.rows.filter((row) => row.state.state === 'unavailable-on-this-mac').length : 0
  const installable = new Set(installableComponentIds(status))
  const selectedBytes = selectedDownloadBytes(status, pane.selected)
  const busy = Boolean(status.queue.running || status.queue.waiting.length)
  const runningRow = status.rows.find((row) => row.id === status.queue.running)
  const progress = runningRow ? `${runningRow.label}: ${componentStatusLabel(runningRow)}` : ''
  const groups = (['runtimes', 'weights', 'external', 'system'] as const)
    .map((group) => ({ group, rows: visible.filter((row) => row.group === group) }))
    .filter((entry) => entry.rows.length > 0)

  return (
    <section className="settings-section components-pane" aria-labelledby="settings-components-heading">
      <div className="settings-section-header">
        <h2 id="settings-components-heading">Components</h2>
        <div className="settings-action-list settings-section-header-actions">
          <TextButton icon={<Download size={14} aria-hidden="true" />} disabled={pane.selected.size === 0} onClick={() => void pane.installSelected()}>
            {pane.selected.size ? `Install selected (${formatByteSize(selectedBytes)})` : 'Install selected'}
          </TextButton>
          {busy ? <TextButton variant="subtle" icon={<X size={14} aria-hidden="true" />} onClick={pane.cancelAll}>Cancel all</TextButton> : null}
        </div>
      </div>
      <small className="settings-muted">
        Optional parts Poutine downloads at pinned versions, checks against their checksums and keeps in its own folder.
        {status.freeBytes !== undefined ? ` ${formatByteSize(status.freeBytes)} free on this device.` : ''}
        {hidden ? ` ${hidden} MLX components need a Mac with Apple silicon and are not shown.` : ''}
      </small>
      <div className="sr-only" aria-live="polite">{progress}</div>
      <table className="components-table">
        <caption className="sr-only">Components</caption>
        <thead>
          <tr>
            <th scope="col">
              <CheckboxInput
                label="Select every component that can be installed"
                checked={installable.size > 0 && [...installable].every((id) => pane.selected.has(id))}
                disabled={installable.size === 0}
                onChange={pane.selectAll}
              />
            </th>
            <th scope="col">Component</th>
            <th scope="col">Status</th>
            <th scope="col">Version and source</th>
            <th scope="col">Size</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        {groups.map(({ group, rows }) => (
          <tbody key={group}>
            <tr className="components-group-row">
              <th scope="colgroup" colSpan={6}>{group === 'system' && windows ? 'Built in' : groupTitles[group]}</th>
            </tr>
            {rows.map((row) => {
              const running = rowRunningState(statuses, row.id)
              const failure = componentFailure(row)
              return (
                <tr key={row.id} id={componentRowElementId(row.id)} className={cx('components-row', pane.selected.has(row.id) && 'is-selected')}>
                  <td>
                    {installable.has(row.id) ? (
                      <CheckboxInput label={`Select ${row.label}`} checked={pane.selected.has(row.id)} onChange={(checked) => pane.toggle(row.id, checked)} />
                    ) : null}
                  </td>
                  <th scope="row" className="components-row-name">
                    <strong>{row.label}</strong>
                    <small className="settings-muted">{row.purpose}</small>
                    {row.path ? <small className="mlx-model-id">{row.path}</small> : null}
                    {row.howToInstall && row.state.state === 'not-installed' ? <small className="settings-muted">How to install: {row.howToInstall}</small> : null}
                  </th>
                  <td>
                    <span className="components-row-status">{componentStatusLabel(row)}</span>
                    {running ? <small className="settings-muted">{componentRunningText(running, formatTime)}</small> : null}
                    {failure ? <StatusLine error role="alert">{failure}</StatusLine> : null}
                    {row.verifying ? <InlineNotice live>{`Verifying ${row.verifying.totalBytes > 0 ? Math.round((row.verifying.checkedBytes / row.verifying.totalBytes) * 100) : 0}%…`}</InlineNotice> : null}
                    {row.verified ? <StatusLine error={!row.verified.ok}>{row.verified.message}</StatusLine> : null}
                  </td>
                  <td>
                    <span>{componentVersionText(row)}</span>
                    <small className="settings-muted">{row.source}</small>
                  </td>
                  <td><small>{componentSizeText(row)}</small></td>
                  <td><RowActions row={row} pane={pane} /></td>
                </tr>
              )
            })}
          </tbody>
        ))}
      </table>
      <ComponentStatusTable statuses={statuses} />
      {pane.notice ? <StatusLine error={pane.notice.error} role={pane.notice.error ? 'alert' : undefined}>{pane.notice.text}</StatusLine> : null}
      <ComponentSourcesSettings />
    </section>
  )
}
