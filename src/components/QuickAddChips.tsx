import { X } from 'lucide-react'
import {
  quickAddChipDescription,
  type QuickAddChip
} from '../domain/quickAddChips'

/** The chips under a quick-add field: what the save will store, each with a remove button. */
export function QuickAddChips({ chips, disabled, onRemove }: { chips: readonly QuickAddChip[]; disabled?: boolean; onRemove: (chip: QuickAddChip) => void }) {
  if (chips.length === 0) return null
  return (
    <ul className="quick-add-chips" aria-label="Read from the title">
      {chips.map((chip) => (
        <li key={chip.key} className="attachment-chip quick-add-chip" data-kind={chip.kind} aria-label={quickAddChipDescription(chip)}>
          <span>{chip.label}</span>
          <button
            type="button"
            className="button-base button-icon-inline button-chip button-x"
            aria-label={`Remove ${quickAddChipDescription(chip)}`}
            disabled={disabled}
            onClick={() => onRemove(chip)}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  )
}
