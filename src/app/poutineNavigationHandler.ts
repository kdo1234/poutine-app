import { parsePoutineNavigationLink, type PoutineNavigationTarget, type PoutineTaskLinkFilter } from '../domain/poutineNavigationLinks'
import { defaultTaskListFilters, type TaskListFilters } from '../domain/taskListFilters'

/**
 * What a parsed poutine:// navigation target does to the workspace. Kept
 * pure and dependency-free (no React, no AppShellInner) so it is testable
 * without rendering anything — see useIosNavigationLinks.ts for the thin
 * hook that wires this to the real app actions.
 */
export type PoutineNavigationHandlerDeps = {
  openTasksList: () => void
  setTaskListFilters: (filters: TaskListFilters) => void
  openObject: (id: string) => void
  showMessage: (message: string) => void
  /** The open vault's id: a link naming another vault opens nothing (Y14). */
  vaultId: string
  /** A known vault's name, for "This link is for <vault>". */
  vaultName: (vaultId: string) => string | undefined
}

/** What a link made in another vault says instead of opening an object of the wrong vault (Y14). */
export function poutineNavigationOtherVaultMessage(vaultName: string | undefined) {
  return vaultName
    ? `This link is for ${vaultName}. Open that vault to follow it.`
    : 'This link is for a vault that is not open on this device.'
}

export function poutineNavigationUnknownLinkMessage(url: string) {
  return url
    ? `Poutine doesn't recognize this link: ${url}`
    : "Poutine doesn't recognize this link."
}

function taskListFiltersForNavigationFilter(filter: PoutineTaskLinkFilter | undefined): TaskListFilters {
  if (filter === 'today') return { ...defaultTaskListFilters, mode: 'today' }
  if (filter === 'urgent') return { ...defaultTaskListFilters, priority: 'urgent' }
  return { ...defaultTaskListFilters }
}

function handlePoutineNavigationTarget(target: PoutineNavigationTarget, deps: PoutineNavigationHandlerDeps) {
  if (target.type === 'tasks') {
    deps.openTasksList()
    deps.setTaskListFilters(taskListFiltersForNavigationFilter(target.filter))
    return
  }
  if (target.type === 'object') {
    if (target.vaultId && target.vaultId !== deps.vaultId) deps.showMessage(poutineNavigationOtherVaultMessage(deps.vaultName(target.vaultId)))
    else deps.openObject(target.id)
    return
  }
  deps.showMessage(poutineNavigationUnknownLinkMessage(target.url))
}

export function handlePoutineNavigationUrl(url: string, deps: PoutineNavigationHandlerDeps) {
  handlePoutineNavigationTarget(parsePoutineNavigationLink(url), deps)
}
