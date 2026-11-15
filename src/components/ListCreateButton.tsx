import type { MouseEvent } from 'react'
import { Plus } from 'lucide-react'
import { ActionIconButton } from './ActionIconButton'

type ListCreateButtonProps = {
  label: string
  disabled?: boolean
  className?: string
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void
}

export function ListCreateButton({ label, disabled = false, className = 'list-create-button', onClick, onContextMenu }: ListCreateButtonProps) {
  return (
    <ActionIconButton
      variant="panel"
      className={className}
      disabled={disabled}
      label={label}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <Plus size={13} />
    </ActionIconButton>
  )
}
