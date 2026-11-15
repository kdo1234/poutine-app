// Deterministic id for a Learn card (docs/learn-module-design.md): the card a
// study's `learnRef` names gets the same id on every device, so two devices
// that each create it before they sync write the same file, and the field
// merge collapses them, instead of leaving two copies of one card. Same
// recipe as the other hash-derived ids (email-born people, tracker-mirror
// tasks): `card_l` + base32(SHA-256(namespace, sourceId, learnRef))[:16].
// Kept apart from cards.ts so the SHA-256 code stays out of the startup
// bundle; the Learn orchestrators import it on demand. Cards created before
// this keep their random ids: they are found by (sourceId, learnRef), never
// by id.
import { base32 } from './base32'
import { sha256Bytes } from './sha256'

const learnCardIdPrefix = 'card_l'

export function learnCardId(sourceId: string, learnRef: string): string {
  return `${learnCardIdPrefix}${base32(sha256Bytes(`poutine.learn.card-id.v1\n${sourceId}\n${learnRef}`)).slice(0, 16)}`
}
