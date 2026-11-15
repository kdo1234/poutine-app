import type { LatestAsyncState } from '../app/useLatestAsync'
import { ProgressIndicator, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'
import { RefreshActionIcon } from './ActionIcons'

/**
 * `what` names the thing in running text ("the agent runtime status").
 * What a section shows while its load is not ready (SE7, D-SE4): "Loading …", or why it is
 * unavailable with Retry. A section renders this instead of nothing, so it never vanishes.
 */
export function LoadStateNotice({ state, what, onRetry }: { state: Exclude<LatestAsyncState<unknown>, { phase: 'ready' }>; what: string; onRetry: () => void }) {
  if (state.phase === 'loading') return <ProgressIndicator label={`Loading ${what}…`} />
  return (
    <div className="load-state-notice" role="alert">
      <StatusLine error>{`Couldn't load ${what}: ${state.reason}`}</StatusLine>
      <TextButton variant="subtle" icon={<RefreshActionIcon size={14} aria-hidden="true" />} onClick={onRetry}>Retry</TextButton>
    </div>
  )
}
