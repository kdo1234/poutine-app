import { TextButton } from './TextButton'
import { vaultJoinLabels, type VaultJoinChoice, type VaultJoinPrompt as VaultJoinPromptModel } from '../app/vaultJoinPrompt'

/**
 * J4-1: the choice after a first sync refused to merge this vault into a paired device's
 * (src/app/vaultJoinPrompt.ts). Join (merge) syncs again with joinVault; Keep separate
 * leaves both vaults as they are. Renders nothing when no join is pending.
 */
export function VaultJoinPrompt({ prompt, onJoin, onKeepSeparate }: {
  prompt: VaultJoinPromptModel | null
  onJoin: VaultJoinChoice
  onKeepSeparate: VaultJoinChoice
}) {
  if (!prompt) return null
  const current = prompt
  function join() { onJoin(current) }
  function keepSeparate() { onKeepSeparate(current) }
  return (
    <section className="settings-section settings-inline-section vault-join-prompt" aria-label={vaultJoinLabels.region}>
      <div className="sync-pair-status sync-pair-status-error" role="alert">{prompt.message}</div>
      <div className="vault-join-actions">
        <TextButton onClick={join}>{vaultJoinLabels.join}</TextButton>
        <TextButton onClick={keepSeparate}>{vaultJoinLabels.keepSeparate}</TextButton>
      </div>
    </section>
  )
}
