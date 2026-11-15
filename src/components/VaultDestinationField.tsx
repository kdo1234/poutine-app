import { Database } from 'lucide-react'
import { SelectInput } from './FormAtoms'

export type VaultDestination = { vaultId: string; name: string }

/**
 * "Save to" vault picker for captures that arrive without a vault — share
 * sheet imports (Quick Entry) and in-app browser clips (multi-vault M2).
 * Renders nothing while fewer than two vaults are mounted. A native select, so
 * it stays usable above the in-app browser's native view.
 */
export function VaultDestinationField({ destinations, value, onChange, label = 'Save to vault', className }: {
  destinations: readonly VaultDestination[]
  value: string
  onChange: (vaultId: string) => void
  label?: string
  className?: string
}) {
  if (destinations.length < 2) return null
  return (
    <SelectInput label={label} value={value} icon={<Database size={14} aria-hidden="true" />} className={className} onChange={onChange}>
      {destinations.map((destination) => <option key={destination.vaultId} value={destination.vaultId}>{destination.name}</option>)}
    </SelectInput>
  )
}
