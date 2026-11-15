import { decodeJsonOrThrow, isArrayOf, isOptional, isShape, isString } from './jsonDecode'
import { emailBornPersonId } from './personEmailBornId'
import { mailboxKey, normalizeEmail } from './personEmail'
import { createRandomPersonId, isEmailBornPersonId, personSurvivorId, type PersonSurvivorCandidate } from './personIds'

/**
 * The JavaScriptCore entry of the person identity rules (RULE-1): scripts/build-person-bundle.mjs
 * bundles this file and its imports into PoutinePersonBundle.generated.swift, and PoutineSyncCore
 * `PersonIdentity` calls `globalThis.PoutinePersonIdentity`. A list crosses as JSON text. No Node
 * or DOM API is reachable from here.
 */
const isPerson = isShape<PersonSurvivorCandidate>({ id: isString, createdAt: isOptional(isString) })

const poutinePersonIdentity = {
  version: 1,
  normalizeEmail(raw: string): string {
    return normalizeEmail(raw)
  },
  mailboxKey(raw: string): string {
    return mailboxKey(raw)
  },
  emailBornPersonId(email: string, vaultId = ''): string {
    return emailBornPersonId(email, vaultId)
  },
  isEmailBornPersonId(id: string): boolean {
    return isEmailBornPersonId(id)
  },
  /** JSON array of `{ id, createdAt? }` → the survivor id, or '' when the list is empty. */
  survivor(json: string): string {
    return personSurvivorId(decodeJsonOrThrow(json, isArrayOf(isPerson)))
  },
  /** JSON array of ids already taken → `createRandomPersonId`. */
  randomPersonId(json: string): string {
    return createRandomPersonId(decodeJsonOrThrow(json, isArrayOf(isString)))
  },
}

;(globalThis as { PoutinePersonIdentity?: typeof poutinePersonIdentity }).PoutinePersonIdentity = poutinePersonIdentity
