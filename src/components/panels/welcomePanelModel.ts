import { personDisplayName } from '../../app/appHelpers'
import type { FirstRunSetupCheck } from '../../app/firstRunSetup'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest, throwIfMutationFailed } from '../../app/objectMutationCoordinator'
import type { PersonRecord } from '../../domain/types'
import { vaultSettingsKeyFor } from '../../services/vaultSettings'

/** The fields Welcome needs to recognise a person (a loaded record or a read-model row). */
export type WelcomePerson = Pick<PersonRecord, 'id' | 'firstName' | 'lastName' | 'createdAt'>

/**
 * Loaded person records plus the read model's people Welcome asked about (the current
 * user by id, the people named like the typed name). On relaunch the persisted index
 * boots with no loaded records, so the read model is the only place the current user
 * can be found; loaded records are fresher and win.
 */
export function welcomePeople(records: readonly PersonRecord[], indexed: readonly WelcomePerson[] | null | undefined): WelcomePerson[] {
  const seen = new Set(records.map((person) => person.id))
  return [...records, ...(indexed ?? []).filter((person) => !seen.has(person.id) && Boolean(seen.add(person.id)))]
}

export function welcomeFirstNameForCurrentUser(currentUserId: string, people: readonly WelcomePerson[]) {
  if (!currentUserId.trim()) return ''
  const person = people.find((item) => item.id === currentUserId)
  if (!person) return ''
  return person.firstName.trim() || personDisplayName(person).trim()
}

export function visibleFirstRunSetupChecks(checks: readonly FirstRunSetupCheck[]) {
  return checks.filter((check) => check.status === 'failed')
}

export async function persistWelcomePerson(deps: {
  person: PersonRecord
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
}) {
  const report = await deps.saveObjectMutation(saveObjectRequest('person', deps.person, undefined, 'orchestrator'))
  throwIfMutationFailed(report)
}

/**
 * "Add Yourself": the current user is device-local (keyed by vault id, like Settings ›
 * Vault › Current user), never written to the synced settings/settings.yaml — there it
 * spread to every paired device and left this device's own current user unset.
 */
export async function persistWelcomeCurrentUser<Settings extends { vaultId?: string; currentUserId: string }>(deps: {
  vaultPath: string
  vaultSettings: Settings
  personId: string
  saveCurrentUserForVault: (vaultKey: string, personId: string) => Promise<void>
}): Promise<Settings> {
  await deps.saveCurrentUserForVault(vaultSettingsKeyFor(deps.vaultSettings, deps.vaultPath), deps.personId)
  return { ...deps.vaultSettings, currentUserId: deps.personId }
}
