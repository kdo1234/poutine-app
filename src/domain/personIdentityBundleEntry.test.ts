import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it } from 'vitest'
import emailContract from '../../shared/contracts/person/email-normalization.json' with { type: 'json' }
import idContract from '../../shared/contracts/person/person-ids.json' with { type: 'json' }
import { emailBornPersonId } from './personEmailBornId'
import { mailboxKey, normalizeEmail } from './personEmail'
import { isEmailBornPersonId, personSurvivorId } from './personIds'

// The JavaScriptCore bundle (scripts/build-person-bundle.mjs) is the person identity rules
// themselves: a bare context, the host random bytes the banner's crypto uses, and the same
// answers as the TypeScript modules (RULE-1).

type Bridge = {
  normalizeEmail: (raw: string) => string
  mailboxKey: (raw: string) => string
  emailBornPersonId: (email: string, vaultId: string) => string
  isEmailBornPersonId: (id: string) => boolean
  survivor: (json: string) => string
  randomPersonId: (json: string) => string
}

describe('person identity bundle for JavaScriptCore', () => {
  const context: { PoutinePersonIdentity?: Bridge; __poutineHostRandomBytes?: (count: number) => string } = {
    __poutineHostRandomBytes: (count) => randomBytes(count).toString('hex'),
  }
  let bridge: Bridge

  beforeAll(() => {
    const built = spawnSync(process.execPath, ['scripts/build-person-bundle.mjs', '--print'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
    if (built.status !== 0) throw new Error(built.stderr)
    runInNewContext(built.stdout, context)
    bridge = context.PoutinePersonIdentity as Bridge
  })

  it('matches the shared email cases and the TypeScript functions', () => {
    expect(bridge).toBeDefined()
    for (const entry of emailContract.cases) {
      expect(bridge.normalizeEmail(entry.input), entry.name).toBe(entry.email ?? '')
      expect(bridge.mailboxKey(entry.input), entry.name).toBe(entry.mailboxKey ?? '')
      expect(bridge.normalizeEmail(entry.input)).toBe(normalizeEmail(entry.input))
      expect(bridge.mailboxKey(entry.input)).toBe(mailboxKey(entry.input))
    }
  })

  it('matches the shared id cases and the survivor rule', () => {
    for (const entry of idContract.emailBornIds) {
      expect(bridge.emailBornPersonId(entry.email, entry.vaultId), entry.email).toBe(entry.id)
      expect(bridge.emailBornPersonId(entry.email, entry.vaultId)).toBe(emailBornPersonId(entry.email, entry.vaultId))
    }
    for (const entry of idContract.isEmailBorn) {
      expect(bridge.isEmailBornPersonId(entry.id), entry.id).toBe(entry.expected)
      expect(bridge.isEmailBornPersonId(entry.id)).toBe(isEmailBornPersonId(entry.id))
    }
    for (const entry of idContract.survivors) {
      const json = JSON.stringify(entry.people)
      expect(bridge.survivor(json), entry.name).toBe(entry.survivor)
      expect(bridge.survivor(JSON.stringify([...entry.people].reverse())), entry.name).toBe(entry.survivor)
      expect(bridge.survivor(json)).toBe(personSurvivorId(entry.people))
    }
  })

  it('mints a random person id that is not email-born and not already taken', () => {
    const taken = 'person_00000000'
    const id = bridge.randomPersonId(JSON.stringify([taken]))
    expect(id).toMatch(/^person_[a-z0-9]{8}$/u)
    expect(id).not.toBe(taken)
    expect(bridge.isEmailBornPersonId(id)).toBe(false)
  })
})
