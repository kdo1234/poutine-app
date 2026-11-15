import { usePanelSaveHold } from '../app/panelSaveHold'
import { StatusLine } from './FormAtoms'
import { InlineNotice } from './InlineNotice'
import { TextButton } from './TextButton'

/**
 * The status row of a panel held open by its own late save (W6a): "Saving…" while its write is
 * pending; "Couldn't save — <reason>" with Retry and Close anyway when this panel's own object
 * failed to save. Nothing for any other panel or state.
 */
export function PanelSaveHoldNotice({ panelId }: { panelId: string }) {
  const hold = usePanelSaveHold(panelId)
  if (!hold) return null
  if (hold.status === 'saving') return <InlineNotice live className="panel-save-hold">Saving…</InlineNotice>
  return (
    <InlineNotice live className="panel-save-hold">
      <StatusLine error role="alert">{`Couldn't save — ${hold.reason}`}</StatusLine>
      {' '}
      <TextButton onClick={hold.retry}>Retry</TextButton>
      {' '}
      <TextButton onClick={hold.closeAnyway}>Close anyway</TextButton>
    </InlineNotice>
  )
}
