import { useState } from 'react'
import { Undo2 } from 'lucide-react'
import { revertAgentRunWithConfirmation } from '../app/agentRunRevert'
import { StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'

/**
 * The one "Revert this run" / "Undo this revert" control (D1d, UI-2).
 * History and the run log both call `revertAgentRunWithConfirmation`.
 */
export function AgentRunRevertAction({ vaultPath, revision, undo = false, className, onReverted }: {
  vaultPath: string
  revision: string
  undo?: boolean
  className?: string
  onReverted?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null)
  const revert = async () => {
    setBusy(true)
    try {
      const next = await revertAgentRunWithConfirmation(vaultPath, revision)
      setOutcome(next)
      if (next?.ok) onReverted?.()
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <TextButton variant="subtle" className={className} icon={<Undo2 data-directional size={14} aria-hidden="true" />} disabled={busy} onClick={() => void revert()}>
        {busy ? 'Reverting…' : undo ? 'Undo this revert' : 'Revert this run'}
      </TextButton>
      {outcome ? (
        <StatusLine error={!outcome.ok} role={outcome.ok ? 'status' : 'alert'}>{outcome.message}</StatusLine>
      ) : null}
    </>
  )
}
