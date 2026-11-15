import { FolderPlus, FolderX, Layers, X } from 'lucide-react'
import type { MountedVaultsController } from '../app/useMountedVaultsController'
import { syncStatusSummary, useMountedVaultSyncStatus } from '../app/syncStatusStore'
import { cx } from '../app/uiText'
import { TextButton } from './TextButton'
import { StatusLine } from './FormAtoms'

function VaultBadgeDot({ initial, colorIndex }: { initial: string; colorIndex: number }) {
  return <span className="vault-badge-dot" data-vault-color={colorIndex} aria-hidden="true">{initial}</span>
}

/** One mounted vault's own sync status (LAN / Remote), recorded from its repo-tagged sync events. */
function MountedVaultSyncLabel({ path }: { path: string }) {
  const summary = syncStatusSummary(useMountedVaultSyncStatus(path))
  if (summary.tone === 'none') return null
  return <small className={cx('mounted-vaults-role', summary.tone === 'error' && 'is-error')} title={summary.lines.join('\n')}>{summary.label}</small>
}

/**
 * The phone-sized mount manager (multi-vault M2): Settings on iPhone, iPad and
 * desktop. One row per mounted vault (primary first: "Primary", or make
 * primary / unmount), one row per other known vault (mount), "Mount another
 * vault…" when the host has a folder picker, and the notice / copied-vault
 * confirmation. Everything goes through the MountedVaultsController.
 */
export function MountedVaultsSection({ controller }: { controller: MountedVaultsController }) {
  const { mounted, known } = controller
  return (
    <section className="settings-section mounted-vaults-section" aria-labelledby="settings-mounted-vaults-heading">
      <div className="settings-section-header">
        <h2 id="settings-mounted-vaults-heading">Mounted vaults</h2>
      </div>
      <StatusLine>Lists and search show every mounted vault. Opening an item from another vault makes that vault primary; the others stay mounted.</StatusLine>
      <ul className="mounted-vaults-list" aria-label="Mounted vaults">
        {mounted.map((vault) => (
          <li key={vault.vaultId} className="mounted-vaults-row" data-vault-id={vault.vaultId}>
            <VaultBadgeDot initial={vault.badge.initial} colorIndex={vault.badge.colorIndex} />
            <span className="mounted-vaults-name" title={vault.path}>{vault.name}</span>
            {vault.primary ? <span className="mounted-vaults-role">Primary</span> : null}
            {!vault.primary && vault.status === 'booting' ? <span className="mounted-vaults-role">Loading…</span> : null}
            <MountedVaultSyncLabel path={vault.path} />
            {!vault.primary ? (
              <span className="mounted-vaults-actions">
                <TextButton variant="subtle" icon={<Layers size={14} />} aria-label={`Make ${vault.name} primary`} onClick={() => { void controller.makePrimary(vault.vaultId) }}>Make primary</TextButton>
                <TextButton variant="subtle" icon={<FolderX size={14} />} aria-label={`Unmount ${vault.name}`} onClick={() => { void controller.unmount(vault.vaultId) }}>Unmount</TextButton>
              </span>
            ) : null}
            {vault.errors.length > 0 ? <StatusLine error className="mounted-vaults-error">{vault.errors[0]}</StatusLine> : null}
          </li>
        ))}
      </ul>
      {known.length > 0 ? (
        <ul className="mounted-vaults-list" aria-label="Other vaults">
          {known.map((vault) => (
            <li key={vault.vaultId} className="mounted-vaults-row" data-vault-id={vault.vaultId}>
              <span className="mounted-vaults-name" title={vault.path}>{vault.name}</span>
              <span className="mounted-vaults-actions">
                {vault.needsRepick ? (
                  <TextButton variant="subtle" icon={<FolderPlus size={14} />} aria-label={`Pick ${vault.name} again`} disabled={controller.busy} onClick={() => { void controller.chooseAndMount() }}>Pick again…</TextButton>
                ) : (
                  <TextButton variant="subtle" icon={<FolderPlus size={14} />} aria-label={`Mount ${vault.name}`} disabled={controller.busy} onClick={() => { void controller.mountPath(vault.path) }}>Mount</TextButton>
                )}
              </span>
              {vault.needsRepick ? <small className="mounted-vaults-role mounted-vaults-error">Access to this folder expired.</small> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {controller.canChooseFolder ? (
        <TextButton icon={<FolderPlus size={14} />} disabled={controller.busy} onClick={() => { void controller.chooseAndMount() }}>Mount another vault…</TextButton>
      ) : null}
      <MountedVaultsNotice controller={controller} />
    </section>
  )
}

/** Mount errors and the copied-vault confirmation (Settings section and the desktop sidebar vault row). */
export function MountedVaultsNotice({ controller }: { controller: MountedVaultsController }) {
  const copy = controller.pendingCopy
  if (copy) {
    return (
      <div className="mounted-vaults-notice" role="alert" aria-label="Copied vault">
        <p>{copy.primary
          ? `“${copy.name}” is a copy of the vault at ${copy.originalPath}. Opening it needs the copy to get its own identity (the original is not changed).`
          : `“${copy.name}” is a copy of the vault at ${copy.originalPath}. Mounting both needs the copy to get its own identity (the original is not changed).`}</p>
        <span className="mounted-vaults-actions">
          <TextButton disabled={controller.busy} onClick={() => { void controller.confirmCopy() }}>Give the copy its own identity</TextButton>
          <TextButton variant="subtle" onClick={controller.dismissCopy}>Cancel</TextButton>
        </span>
      </div>
    )
  }
  if (!controller.notice) return null
  return (
    <div className="mounted-vaults-notice" role="status">
      <StatusLine error>{controller.notice}</StatusLine>
      <TextButton variant="subtle" icon={<X size={14} />} aria-label="Dismiss" onClick={controller.dismissNotice}>Dismiss</TextButton>
    </div>
  )
}
