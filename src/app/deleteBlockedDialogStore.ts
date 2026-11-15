import { createChangeSignal } from '../domain/externalStore'
import type { DeleteCheck, DeleteHolder, SelectTooGather } from './deleteGate'

/**
 * The state behind `DeleteBlockedDialog`, kept apart from the delete flow so quick add doesn't
 * pull the delete code in (tests/perf/bundleBudget.perf.test.ts). One request at a time.
 */
type DeleteLinker = Extract<DeleteCheck, { status: 'blocked' }>['linkers'][number]
export type DeleteSelectOffer = Extract<SelectTooGather, { status: 'gathered' }>

export type DeleteBlockedChoice =
  | { action: 'cancel' }
  | { action: 'archive' }
  | { action: 'open'; kind: string; id: string }
  | { action: 'delete'; ids: ReadonlySet<string> }

export type DeleteBlockedRequest = {
  label: string
  message: string
  linkers: readonly DeleteLinker[]
  holders: readonly DeleteHolder[]
  /** Null when the offer isn't available (over the cap, or the start can never go). */
  offer: DeleteSelectOffer | null
  overCap: boolean
  resolve: (choice: DeleteBlockedChoice) => void
}

let current: DeleteBlockedRequest | null = null
const changes = createChangeSignal()

function publish(next: DeleteBlockedRequest | null) {
  current = next
  changes.notify()
}

/** Opens the dialog; a second ask while one is open settles the first as `cancel`. */
export function askDeleteBlocked(request: Omit<DeleteBlockedRequest, 'resolve'>): Promise<DeleteBlockedChoice> {
  current?.resolve({ action: 'cancel' })
  return new Promise((resolve) => {
    const open: DeleteBlockedRequest = { ...request, resolve }
    publish(open)
  })
}

export function deleteBlockedSnapshot(): DeleteBlockedRequest | null {
  return current
}

export function subscribeDeleteBlocked(listener: () => void): () => void {
  return changes.subscribe(listener)
}

export function settleDeleteBlocked(choice: DeleteBlockedChoice): void {
  const open = current
  if (!open) return
  publish(null)
  open.resolve(choice)
}
