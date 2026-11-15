import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/person/person-ids.json' with { type: 'json' }
import { createRandomPersonId, isEmailBornPersonId, personSurvivorId } from './personIds'
import { emailBornPersonId } from './personEmailBornId'
import { isPoutineId } from './ids'
import { sha256Bytes } from './sha256'

// TS half of shared/contracts/person/person-ids.json; the Swift sync core
// asserts the same cases (PersonIdentityContractTests.swift).
describe('person id contract (shared/contracts/person)', () => {
  it.each(contract.emailBornIds.map((entry) => [`${entry.email} / ${entry.vaultId || 'no vault'}`, entry] as const))('email-born id for %s', (_name, entry) => {
    expect(emailBornPersonId(entry.email, entry.vaultId)).toBe(entry.id)
  })

  it.each(contract.isEmailBorn.map((entry) => [entry.id, entry.expected] as const))('isEmailBornPersonId(%s) = %s', (id, expected) => {
    expect(isEmailBornPersonId(id)).toBe(expected)
  })

  it('email-born and random ids are valid person ids', () => {
    expect(isPoutineId(emailBornPersonId('alex@example.com', 'v'), 'person')).toBe(true)
    const random = createRandomPersonId()
    expect(random).toMatch(/^person_[a-z0-9]{8}$/)
    expect(isPoutineId(random, 'person')).toBe(true)
    expect(isEmailBornPersonId(random)).toBe(false)
  })

  it('random ids never collide with the given existing ids', () => {
    const taken = new Set<string>()
    for (let index = 0; index < 50; index += 1) taken.add(createRandomPersonId(taken))
    expect(taken.size).toBe(50)
  })
})

describe('sha256', () => {
  const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  it('matches the FIPS 180-2 test vectors', () => {
    expect(hex(sha256Bytes(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(hex(sha256Bytes('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(hex(sha256Bytes('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
    expect(hex(sha256Bytes('a'.repeat(1000)))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3')
  })
})

describe('auto-merge survivor rule (shared/contracts/person/person-ids.json)', () => {
  it.each(contract.survivors.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
    expect(personSurvivorId(entry.people)).toBe(entry.survivor)
    expect(personSurvivorId([...entry.people].reverse())).toBe(entry.survivor)
  })
})
