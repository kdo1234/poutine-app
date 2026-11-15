import { createChangeSignal } from '../domain/externalStore'
/** Which Learn tab a palette or menu command asked to show. Consumed once when Learn applies it. */
export type LearnStudyTab = 'review' | 'cards' | 'hard' | 'stats' | 'library' | 'path'

let pending: LearnStudyTab | null = null
const changes = createChangeSignal()

function emit(): void {
  changes.notify()
}

export function requestLearnTab(tab: LearnStudyTab): void {
  pending = tab
  emit()
}

export function learnTabPending(): LearnStudyTab | null {
  return pending
}

export function subscribeLearnTab(listener: () => void): () => void {
  return changes.subscribe(listener)
}

export function consumeLearnTab(): LearnStudyTab | null {
  const tab = pending
  pending = null
  if (tab) emit()
  return tab
}
