import { base32 } from '../base32'
import { sha256Bytes } from '../sha256'

/** Deterministic id for a person the tracker mirror creates from a tracker
 *  account whose email is hidden (Jira Cloud): `person_t_` + base32 of the
 *  account key, salted with the vault id like email-born ids. A run that
 *  stopped before saving adopts the same person instead of a duplicate. */
export function trackerAccountPersonId(accountKey: string, vaultId = ''): string {
  return `person_t_${base32(sha256Bytes(`poutine.person.tracker-account-id.v1\n${vaultId}\n${accountKey}`)).slice(0, 16)}`
}
