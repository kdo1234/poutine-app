/**
 * The LAN helper asks the renderer to flush unsaved drafts before it commits the vault
 * (`flush_drafts_request`, acked with `flush_drafts_done`; the helper waits up to 5 s).
 * With every window closed (the Mac app keeps syncing in the background) nothing can
 * hold a draft and nobody would ack, so main answers at once.
 */
export function answerDraftFlushWithoutWindows(
  event: { kind?: string; commandId?: string },
  openWindowCount: number,
  send: (command: { id: string; command: 'flush_drafts_done' }) => void,
): boolean {
  if (event.kind !== 'flush_drafts_request' || !event.commandId || openWindowCount > 0) return false
  send({ id: event.commandId, command: 'flush_drafts_done' })
  return true
}
