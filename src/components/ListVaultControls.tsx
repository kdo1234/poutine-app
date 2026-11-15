import { useRef, useState } from 'react'
import { Database, FolderPlus } from 'lucide-react'
import { MenuItem, SelectInput } from './FormAtoms'
import { ListCreateButton } from './ListCreateButton'
import { ActionMenu } from './ActionMenu'

export type ListVault = { vaultId: string; name: string }

/**
 * A merged list's vault filter (multi-vault M2): all mounted vaults, or one.
 * Renders nothing while fewer than two vaults are mounted. Filter state is the
 * MountedVaultsController's; the list's session query honours it.
 */
export function VaultFilterField({ vaults, value, onChange }: { vaults: readonly ListVault[]; value: string; onChange: (vaultId: string) => void }) {
  if (vaults.length < 2) return null
  return (
    <SelectInput label="Vault" value={value} className="list-vault-filter" icon={<Database size={14} aria-hidden="true" />} onChange={onChange}>
      <option value="">All vaults</option>
      {vaults.map((vault) => <option key={vault.vaultId} value={vault.vaultId}>{vault.name}</option>)}
    </SelectInput>
  )
}

/**
 * A list's "New" button across mounted vaults (M2): creates in the list's
 * filtered vault, in the primary while one vault is mounted, and otherwise
 * asks which vault (AnchoredPopover + MenuItem).
 */
export function ListCreateInVaultButton({ label, disabled = false, vaults, primaryVaultId, filterVaultId, onCreate }: {
  label: string
  disabled?: boolean
  vaults: readonly ListVault[]
  primaryVaultId: string
  filterVaultId: string
  onCreate: (vaultId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLSpanElement>(null)

  return (
    <span ref={anchorRef} className="list-create-in-vault">
      <ListCreateButton
        label={label}
        disabled={disabled}
        onClick={() => {
          if (vaults.length < 2) onCreate(primaryVaultId)
          else if (filterVaultId) onCreate(filterVaultId)
          else setOpen((current) => !current)
        }}
      />
      {open ? (
        <ActionMenu anchorRef={anchorRef} onDismiss={() => setOpen(false)} className="chat-context-menu" aria-label={`${label} in vault`} placement="bottom-start">
          {vaults.map((vault) => (
            <MenuItem key={vault.vaultId} icon={<FolderPlus size={14} />} onClick={() => { setOpen(false); onCreate(vault.vaultId) }}>
              {`In ${vault.name}`}
            </MenuItem>
          ))}
        </ActionMenu>
      ) : null}
    </span>
  )
}
