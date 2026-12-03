import { useRef, useState, type ReactNode } from 'react'
import { Check, ChevronsUpDown, FolderOpen, FolderPlus, FolderSearch, FolderX, Layers } from 'lucide-react'
import { MenuItem } from './FormAtoms'
import { type VaultRecord } from '../platform/vaultIdentity'
import { TextButton } from './TextButton'
import { ActionMenu } from './ActionMenu'
import { useDeviceClass } from '../app/deviceClassContext'
import { vaultSwitcherEntries } from './vaultSwitcherEntries'

/** Multi-vault M2: the window's mounted set, driven by the MountedVaultsController. */
type VaultSwitcherMounting = {
  /** Vaults mounted beside the current one. */
  mountedIds: readonly string[]
  onMount: (path: string) => void
  onUnmount: (vaultId: string) => void
  /** Bring a mounted vault forward (the current one stays mounted). */
  onMakePrimary: (vaultId: string) => void
  onChooseAndMount?: () => void
}

export type VaultSwitcherProps = {
  vaultRegistry: Record<string, VaultRecord>
  currentVaultId: string
  currentVaultName: string
  onOpenVault: (path: string) => void
  onChooseVault: () => void
  /** Desktop: reveal the open vault's folder in Finder. */
  onRevealVault?: () => void
  /** Extra content after the vault name (e.g. the access badge). */
  children?: ReactNode
  mounting?: VaultSwitcherMounting
}

/**
 * Vault switcher in the desktop sidebar vault row (U2): the row shows the open
 * vault's name and opens a menu of known vaults (most recent first), "Open
 * another vault…" and (desktop) "Reveal in Finder" or "Reveal in Explorer". Switching goes through the
 * same app commands as File › Choose Vault (`file.openVaultPath` /
 * `file.chooseVault`). With `mounting` (M2) the name shows "+N" for vaults
 * mounted beside it; picking a mounted vault brings it forward, and the menu
 * mounts known vaults beside the open one, unmounts mounted ones and mounts
 * from the chooser. Composes AnchoredPopover + MenuItem.
 */
export function VaultSwitcher({ vaultRegistry, currentVaultId, currentVaultName, onOpenVault, onChooseVault, onRevealVault, children, mounting }: VaultSwitcherProps) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)

  const revealLabel = useDeviceClass() === 'windows' ? 'Reveal in Explorer' : 'Reveal in Finder'
  const entries = vaultSwitcherEntries(vaultRegistry, currentVaultId)
  const mountedIds = new Set(mounting?.mountedIds ?? [])
  const mountedEntries = entries.filter((entry) => mountedIds.has(entry.id))
  const mountableEntries = entries.filter((entry) => !entry.current && !mountedIds.has(entry.id))
  return (
    <>
      <TextButton
        ref={anchorRef}
        variant="subtle"
        className="sidebar-vault-switcher"
        trailingIcon={<ChevronsUpDown />}
        unwrappedChildren
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Switch vault (current: ${currentVaultName || 'none'})`}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="sidebar-vault-switcher-name" title={currentVaultName || 'No vault'}>{currentVaultName || 'No vault'}</span>
        {mountedIds.size > 0 ? <span className="sidebar-vault-switcher-mounted" aria-hidden="true">+{mountedIds.size}</span> : null}
      </TextButton>
      {children}
      {open ? (
        <ActionMenu anchorRef={anchorRef} onDismiss={() => setOpen(false)} className="chat-context-menu vault-switcher-menu" aria-label="Vaults" placement="top-start">
          {entries.map((entry) => (
            <MenuItem
              key={entry.id}
              icon={entry.current ? <Check size={14} /> : mountedIds.has(entry.id) ? <Layers size={14} /> : <span className="vault-switcher-spacer" />}
              onClick={() => {
                setOpen(false)
                if (entry.current) return
                if (mounting && mountedIds.has(entry.id)) mounting.onMakePrimary(entry.id)
                else onOpenVault(entry.path)
              }}
            >
              {entry.name}
            </MenuItem>
          ))}
          {mounting ? (
            <>
              {mountableEntries.map((entry) => (
                <MenuItem key={`mount:${entry.id}`} icon={<FolderPlus size={14} />} onClick={() => { setOpen(false); mounting.onMount(entry.path) }}>
                  {`Mount “${entry.name}” beside`}
                </MenuItem>
              ))}
              {mountedEntries.map((entry) => (
                <MenuItem key={`unmount:${entry.id}`} icon={<FolderX size={14} />} onClick={() => { setOpen(false); mounting.onUnmount(entry.id) }}>
                  {`Unmount “${entry.name}”`}
                </MenuItem>
              ))}
              {mounting.onChooseAndMount ? (
                <MenuItem icon={<FolderPlus size={14} />} onClick={() => { setOpen(false); mounting.onChooseAndMount?.() }}>
                  Mount another vault…
                </MenuItem>
              ) : null}
            </>
          ) : null}
          <MenuItem icon={<FolderOpen size={14} />} onClick={() => { setOpen(false); onChooseVault() }}>
            Open another vault…
          </MenuItem>
          {onRevealVault ? (
            <MenuItem icon={<FolderSearch size={14} />} onClick={() => { setOpen(false); onRevealVault() }}>
              {revealLabel}
            </MenuItem>
          ) : null}
        </ActionMenu>
      ) : null}
    </>
  )
}
