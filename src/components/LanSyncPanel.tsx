import { SyncPanel } from './SyncPanel'
import { useLanSync } from './useLanSync'
import { lanSyncPanelMeta } from '../app/panelMeta'
import { RemoteSyncSettings } from './RemoteSyncSettings'
import { awaitRemoteSyncStatus, sendRemoteSyncCommand } from '../app/remoteSyncAdapter'
import { useSyncConflictVaults } from '../app/syncConflictVaults'
import { VaultJoinPrompt } from './VaultJoinPrompt'
import { platformCapabilities } from '../app/platformPolicy'

export type LanSyncPanelProps = {
  vaultPath: string
  openRawFilePanel?: (title: string, path: string) => Promise<void> | void
  openEditableRawFilePanel?: (title: string, path: string) => Promise<void> | void
}

/**
 * LAN Sync tab. Reuses the shared {@link SyncPanel} UI (device list, sync
 * status, event log, conflict inbox) driven by {@link useLanSync}. Coexists
 * pairing trust and conflicts are shared across
 * transports.
 */
export function LanSyncPanel({ vaultPath, openRawFilePanel, openEditableRawFilePanel }: LanSyncPanelProps) {
  const lan = useLanSync({ vaultPath })
  // The Conflict Inbox lists every vault this window mounted, each from its own inbox.
  const conflictVaults = useSyncConflictVaults(vaultPath)
  const showLanPairing = platformCapabilities().lanSync
  return (
    <div className="lan-sync-panel">
      {showLanPairing ? <VaultJoinPrompt prompt={lan.lanVaultJoinPrompt} onJoin={lan.joinLanVault} onKeepSeparate={lan.keepLanVaultSeparate} /> : null}
      <SyncPanel
        showLanPairing={showLanPairing}
        meta={lanSyncPanelMeta}
        syncEvents={lan.lanSyncEvents}
        persistedLastSeen={lan.persistedLastSeen}
        pairedDeviceList={lan.lanPairedDevices}
        refreshPairedDevices={lan.refreshLanPairedDevices}
        schedulePairedDevicesRefresh={lan.scheduleLanPairedDevicesRefresh}
        pairedDevicesStatus={lan.lanPairedDevicesStatus}
        syncPairingCode={lan.lanSyncPairingCode}
        setSyncPairingCode={lan.setLanSyncPairingCode}
        pairingInvitation={lan.lanPairingInvitation}
        syncDeviceIdentity={lan.lanDeviceIdentity}
        setSyncDeviceIdentity={lan.setLanDeviceIdentity}
        updateSyncDeviceIdentity={lan.updateLanDeviceIdentity}
        syncError={lan.lanSyncError}
        setSyncError={lan.setLanSyncError}
        syncStatus={lan.lanSyncStatus}
        autoSyncEnabled={lan.autoLanSyncEnabled}
        setAutoSyncEnabled={lan.setAutoLanSyncEnabled}
        autoSyncLastRunByDevice={lan.autoLanSyncLastRunByDevice}
        autoSyncStatus={lan.autoLanSyncStatus}
        vaultPath={vaultPath}
        sendSyncCommand={lan.sendLanSyncCommand}
        clearSyncData={lan.clearLanData}
        openRawFilePanel={openRawFilePanel}
        openEditableRawFilePanel={openEditableRawFilePanel}
        conflictVaults={conflictVaults}
        remoteSyncSection={(
          <RemoteSyncSettings
            vaultPath={vaultPath}
            onEraseNoteFromRemoteHistory={async (objectPath, previewOnly) => {
              const result = await sendRemoteSyncCommand({
                command: 'erase_remote_note_history',
                repoPath: vaultPath,
                objectPath,
                previewOnly,
              })
              if (!result.ok || !result.commandId) return { ok: false, message: result.reason }
              const reply = await awaitRemoteSyncStatus(result.commandId, 180_000)
              if (!reply) return { ok: false, message: 'The remote did not answer within 3 minutes. The next sync round tries again; its result shows here.' }
              if (reply.kind === 'error' || reply.status === 'error') {
                return { ok: false, message: reply.message, rewrittenCommits: reply.rewrittenCommits }
              }
              return { ok: true, message: reply.message, rewrittenCommits: reply.rewrittenCommits }
            }}
          />
        )}
      />
    </div>
  )
}
