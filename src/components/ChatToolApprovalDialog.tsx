import { useInsertionEffect, useEffect, useRef } from 'react'
import { approvalHeading, queuedApprovalWaitingLabel } from '../domain/chatToolApproval'
import { isObjectKind, objectKindDisplayName } from '../domain/objectKindConfig'
import type { ChatToolApprovalRequest } from '../services/chatToolWrite'
import { CenteredPopup } from './CenteredPopup'
import { PanelScopedPopup } from './PanelScopedPopup'
import { TextButton } from './TextButton'

/** How long every newly shown write ignores Approve, Deny, and Escape: on a fresh mount too, not only after a queued write (FR41). */
export const chatToolApprovalRearmMs = 500

/**
 * One approval dialog. Deny is focused, Escape denies, and a second click is ignored. With `scope` (the
 * asking chat's panel) it is drawn over that chat only and blocks nothing else; without, over the app.
 * A chat's dialog has no expiry: it waits until answered, the run stops, or the agent gives up.
 */
export function ChatToolApprovalDialog({
  pending,
  position,
  scope,
  rearmMs = chatToolApprovalRearmMs,
  onDecide,
}: {
  pending: ChatToolApprovalRequest
  /** This dialog's place among the writes waiting for an answer (D-SJ4). */
  position?: { index: number; total: number }
  /** The asking chat's panel: the dialog covers and blocks only that panel. */
  scope?: HTMLElement | null
  /** The re-arm wait. Only tests pass it; the app always uses the FR41 default. */
  rearmMs?: number
  onDecide: (decision: 'approve' | 'deny') => void
}) {
  const { preview } = pending
  const denyRef = useRef<HTMLButtonElement>(null)
  // Disarmed until the re-arm timer runs, so a click meant for something else never approves.
  // A decision is final for this request: the timer only arms, it never clears `decided`.
  const armed = useRef(false)
  const decided = useRef(false)
  const onDecideRef = useRef(onDecide)
  useInsertionEffect(() => { onDecideRef.current = onDecide })

  function decide(decision: 'approve' | 'deny') {
    if (!armed.current || decided.current) return
    decided.current = true
    onDecideRef.current(decision)
  }

  // CenteredPopup is the modal owner: Escape reaches onClose (deny), the page is inert. A panel-scoped
  // dialog focuses Deny itself, and only when its panel had focus (PanelScopedPopup).
  useEffect(() => {
    armed.current = false
    decided.current = false
    if (!scope) denyRef.current?.focus()
    const rearm = window.setTimeout(() => {
      armed.current = true
    }, rearmMs)
    return () => window.clearTimeout(rearm)
  }, [pending.id, rearmMs, scope])

  const queued = position && position.total > 1 ? `Request ${position.index} of ${position.total}` : ''
  const waiting = pending.delivery === 'queued' ? queuedApprovalWaitingLabel : ''
  const kindName = preview.target.kind && isObjectKind(preview.target.kind) ? objectKindDisplayName(preview.target.kind) : ''
  // The object's name leads; its kind and file are the muted context beside it.
  const targetContext = [kindName, preview.target.path].filter((part) => part).join(' · ')

  const title = approvalHeading(preview, pending.origin)
  const actions = (
    <>
      <TextButton ref={denyRef} onClick={() => decide('deny')}>Deny</TextButton>
      <TextButton variant={preview.destructive ? 'danger' : 'default'} onClick={() => decide('approve')}>Approve</TextButton>
    </>
  )
  const body = (
    <div className="chat-tool-approval">
      {preview.target.label || targetContext ? (
        <p className="chat-tool-approval-target">
          {preview.target.label ? <strong>{preview.target.label}</strong> : null}
          {targetContext ? <span className="chat-tool-approval-context">{targetContext}</span> : null}
        </p>
      ) : null}
      {preview.diff ? (
        <section className="chat-tool-approval-changes" aria-label="Changes">
          <h3 className="chat-tool-approval-heading">Changes</h3>
          <pre className="chat-tool-approval-diff">{preview.diff}</pre>
        </section>
      ) : null}
      {queued || waiting ? (
        <p className="chat-tool-approval-note" aria-label="Approval queue">{[queued, waiting].filter(Boolean).join(' · ')}</p>
      ) : null}
    </div>
  )
  if (scope) {
    return (
      <PanelScopedPopup scope={scope} title={title} initialFocusRef={denyRef} onClose={() => decide('deny')} actions={actions}>
        {body}
      </PanelScopedPopup>
    )
  }
  return (
    <CenteredPopup open title={title} size="sm" onClose={() => decide('deny')} actions={actions}>
      {body}
    </CenteredPopup>
  )
}
