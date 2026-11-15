// Deterministic id for a person born from an email (people-email-keyed.md
// §2.3; contract: shared/contracts/person/person-ids.json). Kept apart from
// personIds.ts so the SHA-256 code stays out of the startup bundle; the app
// loads it through src/app/emailBornPersonIds.ts.
import { normalizeEmail } from './personEmail'
import { emailBornPersonIdPrefix } from './personIds'
import { base32 } from './base32'
import { sha256Bytes } from './sha256'

/** Deterministic id for a person born from `email`, salted with the vault id
 *  so the same address does not correlate across vaults (and merged
 *  multi-vault lists never see one id in two vaults). '' for invalid email. */
export function emailBornPersonId(email: string, vaultId = ''): string {
  const normalized = normalizeEmail(email)
  if (!normalized) return ''
  const digest = sha256Bytes(`poutine.person.email-id.v1\n${vaultId}\n${normalized}`)
  return `${emailBornPersonIdPrefix}${base32(digest).slice(0, 16)}`
}
