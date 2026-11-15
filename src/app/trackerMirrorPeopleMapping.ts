import { mirrorTrackerAccountFromKey, mirrorTrackerAccountKey } from '../domain/trackerMirror/mirrorLinks'
import type { MirrorLink, TrackerProjectPerson } from '../domain/trackerMirror/mirrorTypes'
import type { PersonTrackerAccountRow } from '../services/readModel'
import type { ReadModelReader } from '../services/readModel/client/types'
import { patchPersonTrackerAccounts, type AppMirrorPortDeps } from './trackerMirrorPorts'

/**
 * The tracker people mapping (docs/tracker-mirror.md "GitLab" → "People"): a
 * tracker whose users carry no email Poutine can see (GitLab, for a non-admin)
 * has its users mapped to Poutine people by hand, in Settings → Tracker mirror
 * → People. The tracker's user id is stored on the chosen person as a tracker
 * account (`[external] trackerAccounts`, `<connection id>:<user id>`), the same
 * key the mirror run reads and writes — names and @usernames are display only
 * (KIND-3): the user picks a person with the person picker, and the pick stores
 * that person's id.
 */
export type TrackerPeopleMappingRow = TrackerProjectPerson & {
  /** The Poutine person holding this tracker user, or null. */
  personId: string | null
}

/** The tracker project's people next to the Poutine person holding each one (by account key). */
export function trackerPeopleMappingRows(link: MirrorLink, people: readonly TrackerProjectPerson[], accounts: readonly PersonTrackerAccountRow[]): TrackerPeopleMappingRow[] {
  const holders = new Map<string, string>()
  for (const row of accounts) {
    const externalId = mirrorTrackerAccountFromKey(link, row.account)
    if (externalId && !holders.has(externalId)) holders.set(externalId, row.personId)
  }
  return people.map((person) => ({ ...person, personId: holders.get(person.externalId) ?? null }))
}

export type TrackerPeopleMappingDeps = Pick<AppMirrorPortDeps, 'vaultPath' | 'saveObjectMutation' | 'readVaultText'> & {
  readModel: ReadModelReader
  now?: () => Date
}

/**
 * Maps a tracker user to a Poutine person (`personId`), or unmaps it (null):
 * the account key moves to that person and off every other person holding it,
 * so one tracker user stays one person. Each person file is rewritten from
 * disk through the object mutation coordinator.
 */
export async function setTrackerPersonMapping(deps: TrackerPeopleMappingDeps, link: MirrorLink, externalId: string, personId: string | null): Promise<void> {
  const key = mirrorTrackerAccountKey(link, externalId)
  const rows = await deps.readModel.query('personTrackerAccounts', { prefix: key })
  const holders = [...new Set(rows.filter((row) => row.account === key).map((row) => row.personId))]
  for (const holder of holders) {
    if (holder !== personId) await patchPersonTrackerAccounts(deps, holder, (keys) => keys.filter((candidate) => candidate !== key))
  }
  if (personId) await patchPersonTrackerAccounts(deps, personId, (keys) => [...keys, key])
}
