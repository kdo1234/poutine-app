/**
 * Whether a project name may be used: `taken` when another active project has
 * it (by folded name; ids are minted, never derived from a name: L10N-1);
 * `unknown` when it cannot be checked (no read model). Callers treat
 * anything but `available` as invalid, so an unknown answer never lets a
 * duplicate through. The read-model implementation is
 * `projectNameAvailabilityFromReadModel` (src/app/projectNameReadModel.ts).
 */
type ProjectNameStatus = 'available' | 'taken' | 'unknown'

type ProjectNameAvailabilityOptions = {
  /** The project being edited; its own name never counts as taken. */
  selfId?: string
  /** The edited project's current name, for a project whose record (and id) is
   *  not at hand: keeping that name never counts as taken. */
  selfName?: string
}

export type ProjectNameAvailability = (name: string, options: ProjectNameAvailabilityOptions) => ProjectNameStatus

export const projectNameUncheckedMessage = 'Project names can\'t be checked until the vault index is ready. Try again in a moment.'
