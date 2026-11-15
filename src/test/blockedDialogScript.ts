import { deleteBlockedSnapshot, settleDeleteBlocked, subscribeDeleteBlocked, type DeleteBlockedChoice, type DeleteBlockedRequest } from '../app/deleteBlockedDialogStore'

/**
 * A scripted person for the delete flow's blocked dialog: each request that opens is recorded in
 * `seen` and answered with `choose`. `stop()` ends the script.
 */
export function scriptBlockedDialog(choose: (request: DeleteBlockedRequest, index: number) => DeleteBlockedChoice | Promise<DeleteBlockedChoice> = () => ({ action: 'cancel' })) {
  const seen: DeleteBlockedRequest[] = []
  const unsubscribe = subscribeDeleteBlocked(() => {
    const request = deleteBlockedSnapshot()
    if (!request) return
    seen.push(request)
    const choice = Promise.resolve(choose(request, seen.length - 1))
    void choice.then((chosen) => { if (deleteBlockedSnapshot() === request) settleDeleteBlocked(chosen) })
  })
  return { seen, stop: unsubscribe }
}
