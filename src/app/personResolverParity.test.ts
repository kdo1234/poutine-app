import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { personEmails } from '../domain/personRecord'
import { candidateFullName, personDirectoryFromCandidates, resolvePersonReference, type PersonCandidate, type PersonResolution } from '../domain/personResolver'
import { seededRandom } from '../domain/seededRandom'
import type { PersonRecord } from '../domain/types'
import type { ReadModelOpResult } from '../services/readModel/client/ops'
import { personNameMatchLimit } from '../services/readModel/personIndex'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { makePersonDirectory } from './personDirectory'
import { at } from '../test/at';

// Parity of the person resolver (src/domain/personResolver.ts) over the two directories:
// the list directory over the WHOLE seeded vault (the resolver as it always ran, every
// person in memory) and the app's read-model directory (src/app/personDirectory.ts), whose
// name steps are bounded SQL (`personNameMatches`: folded name keys, prefix ranges, the
// padded-trigram fuzzy candidates). Every input must resolve identically: status, step and
// ids (ambiguous answers included).

const firstNames = [
  'Ana', 'Anna', 'Ann', 'Anne', 'Annie', 'Bo', 'Bob', 'Robin', 'Robyn', 'Roberta', 'José', 'Jose', 'Josie', 'María', 'Maria', 'Mara', 'Marta',
  'Martin', 'Martina', 'Zoë', 'Zoe', 'Chloé', 'Søren', 'Łukasz', 'François', "O'Neil", 'Jean-Luc', '美玲', 'Ming', 'Mei', 'Li', 'Al', 'Alex', 'Alexa',
  'Alexander', 'Sam', 'Samantha', 'Kim', 'Kaito', 'Kara', 'Cara', 'Lin', 'Leigh', 'Noor', 'Nur', 'Émile', 'Emil', 'Emilo', 'Ian', 'Iain', 'Jo', 'Joe',
  'Joey', 'Ra', 'Rae', 'Ray', 'Mary Ann', '  Casey ',
]
const lastNames = [
  '', '', '', 'Smith', 'Smyth', 'Smithe', 'Núñez', 'Nunez', 'Park', 'Parks', 'Quist', 'Hale', 'Hall', 'Kim', 'Lin', "O'Brien", 'García', 'Garcio',
  'Müller', 'Muller', 'Mueller', '王', '李', 'Ivanova', 'Ivanov', 'Van der Berg', 'de la Cruz', 'Ng', 'Ngo', 'Morgan  Ellis',
]
const editAlphabet = ['a', 'e', 'i', 'o', 'n', 'r', 's', 'é', 'ü', 'x', ' ']

function seededPeople(count: number, random: () => number): PersonRecord[] {
  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]
  return Array.from({ length: count }, (_, position) => {
    const firstName = pick(firstNames)
    const lastName = pick(lastNames)
    const id = `person_p${String(position).padStart(4, '0')}`
    const ascii = `${firstName}.${lastName}`.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z.]+/gu, '')
    const emailRoll = random()
    const emails = emailRoll < 0.25 ? [`${ascii || `user${position}`}${position % 7}@example.com`]
      : emailRoll < 0.32 ? [`p${position}@work.test`, `${ascii || 'x'}@home.test`]
        : []
    return personRecordFixture({
      id,
      firstName,
      lastName,
      ...(emails.length > 0 ? { emails, primaryEmail: emails[0] } : {}),
      favorite: random() < 0.1,
      archived: random() < 0.05,
      ...(random() < 0.05 ? { mergedIds: [`person_old${String(position).padStart(4, '0')}`] } : {}),
      createdAt: `2026-0${1 + (position % 9)}-01T00:00:00.000Z`,
    })
  })
}

function edited(text: string, edits: number, random: () => number) {
  let points = Array.from(text)
  for (let step = 0; step < edits; step += 1) {
    const cut = Math.floor(random() * (points.length + 1))
    const letter = at(editAlphabet, Math.floor(random() * editAlphabet.length))
    const kind = Math.floor(random() * 4)
    if (kind === 0 && points.length > 1) points = [...points.slice(0, cut), ...points.slice(cut + 1)]
    else if (kind === 1) points = [...points.slice(0, cut), letter, ...points.slice(cut)]
    else if (kind === 2 && cut < points.length) points = [...points.slice(0, cut), letter, ...points.slice(cut + 1)]
    else if (cut + 1 < points.length) points = [...points.slice(0, cut), at(points, cut + 1), at(points, cut), ...points.slice(cut + 2)]
  }
  return points.join('')
}

function mangledCase(text: string, random: () => number) {
  return Array.from(text).map((letter) => (random() < 0.5 ? letter.toUpperCase() : letter.toLowerCase())).join('')
}

function seededInputs(people: readonly PersonRecord[], random: () => number): string[] {
  const inputs: string[] = []
  for (const person of people) {
    const full = candidateFullName(person)
    const first = person.firstName.trim()
    const last = (person.lastName ?? '').trim()
    inputs.push(full, first, mangledCase(full, random), `  ${full.replace(' ', '   ')}  `, full.normalize('NFD').replace(/\p{M}+/gu, ''))
    if (last) inputs.push(last, edited(last, 1 + Math.floor(random() * 2), random))
    for (const length of [2, 3, 4]) inputs.push(Array.from(first).slice(0, length).join(''), Array.from(full).slice(0, length + 3).join(''))
    inputs.push(edited(first, 1, random), edited(first, 1, random), edited(full, 2, random), edited(full, 1, random))
    inputs.push(`${full} (${person.id})`, person.id, ...(person.mergedIds ?? []))
    for (const email of personEmails(person)) {
      const local = at(email.split('@'), 0)
      inputs.push(email, email.toUpperCase(), `<${email}>`, local, edited(local, 1, random), edited(local, 2, random))
    }
  }
  const gibberish = Array.from({ length: 300 }, () => Array.from({ length: 1 + Math.floor(random() * 9) }, () => editAlphabet[Math.floor(random() * editAlphabet.length)]).join(''))
  return [
    ...inputs,
    ...gibberish,
    '', '   ', 'me', 'Me', 'I', 'i', 'x', 'zz', 'zzz', 'person_nobody', 'Nobody (person_nobody)', 'nobody@example.com', 'mailto:p3@work.test',
    `${candidateFullName(at(people, 0))} (me)`, 'Somebody Else (me)', '美', '美玲', '王', 'ü', 'é é', 'a'.repeat(150), `${candidateFullName(at(people, 1))} ${'x'.repeat(120)}`,
  ]
}

function candidatesOf(people: readonly PersonRecord[]): PersonCandidate[] {
  return people.map((person) => ({
    id: person.id,
    firstName: person.firstName,
    lastName: person.lastName ?? '',
    emails: personEmails(person),
    mergedIds: person.mergedIds ?? [],
    favorite: person.favorite === true,
    archived: person.archived === true,
    createdAt: person.createdAt,
  }))
}

async function indexedView(people: readonly PersonRecord[]) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects: [...people] })
  return testReadModelView(index)
}

/** The owner operation's answer as a resolution (its resolved person row is the label's source). */
function ownerResolution(answer: ReadModelOpResult<'personTextResolution'> | undefined): PersonResolution | undefined {
  if (!answer || answer.status !== 'resolved') return answer
  return { status: answer.status, id: answer.id, via: answer.via }
}

function resolutionKey(resolution: PersonResolution) {
  return resolution.status === 'none' ? 'none' : `${resolution.status}:${resolution.via}`
}

describe('person resolver parity: whole directory in memory vs bounded read-model SQL', () => {
  it('resolves every seeded input identically over a 500-person vault', async () => {
    const random = seededRandom(20261017).next
    // Plus people whose first name nobody else has (the unique-first-name step).
    const unique = ['Quentin', 'Xiomara', 'Yusuf', 'Wendeline', 'Þóra', 'Ólafur', 'Dmitri', 'Henrike'].map((firstName, n) => personRecordFixture({ id: `person_u${n}`, firstName, lastName: n % 2 === 0 ? 'Unique' : '' }))
    const people = [...seededPeople(492, random), ...unique]
    const inputs = seededInputs(people, random)
    const currentUserId = at(people, 0).id
    const whole = personDirectoryFromCandidates(candidatesOf(people))
    const view = await indexedView(people)
    const sql = makePersonDirectory({ personRecords: [], readModel: view })
    const mismatches: string[] = []
    const coverage = new Map<string, number>()
    for (const input of inputs) {
      const expected = resolvePersonReference(input, { directory: whole, currentUserId })
      const actual = resolvePersonReference(input, { directory: sql, currentUserId })
      // The owner-side operation a native chooser sends (the iPad paper editor): the same answer.
      const owner = ownerResolution(view.read('personTextResolution', { text: input, currentUserId }))
      coverage.set(resolutionKey(expected), (coverage.get(resolutionKey(expected)) ?? 0) + 1)
      if (JSON.stringify(actual) !== JSON.stringify(expected)) mismatches.push(`${JSON.stringify(input)}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
      if (JSON.stringify(owner) !== JSON.stringify(expected)) mismatches.push(`${JSON.stringify(input)} (owner op): expected ${JSON.stringify(expected)}, got ${JSON.stringify(owner)}`)
    }
    // POUTINE_PERSON_PARITY_STATS=<file>: the coverage, for reports.
    if (process.env.POUTINE_PERSON_PARITY_STATS) writeFileSync(process.env.POUTINE_PERSON_PARITY_STATS, JSON.stringify({ inputs: inputs.length, people: people.length, coverage: Object.fromEntries([...coverage].sort()) }, null, 2))
    expect(mismatches.slice(0, 20)).toEqual([])
    expect(inputs.length).toBeGreaterThan(10_000)
    // Every step and outcome is exercised, ambiguous ones included.
    for (const key of ['resolved:me', 'resolved:id', 'resolved:redirect', 'resolved:email', 'resolved:name', 'ambiguous:name', 'resolved:first-name', 'ambiguous:first-name', 'resolved:prefix', 'ambiguous:prefix', 'resolved:fuzzy', 'ambiguous:fuzzy', 'none']) {
      expect(coverage.get(key) ?? 0, key).toBeGreaterThan(0)
    }
  }, 60_000)

  it('keeps ambiguity past a step\'s bound (the ids list holds the first ones by id)', async () => {
    const people = [
      ...Array.from({ length: personNameMatchLimit + 30 }, (_, n) => personRecordFixture({ id: `person_s${String(n).padStart(4, '0')}`, firstName: 'Sam', lastName: 'Smith' })),
      ...Array.from({ length: personNameMatchLimit + 30 }, (_, n) => personRecordFixture({ id: `person_t${String(n).padStart(4, '0')}`, firstName: `Tam${n}`, lastName: 'Other' })),
    ]
    const whole = personDirectoryFromCandidates(candidatesOf(people))
    const sql = makePersonDirectory({ personRecords: [], readModel: await indexedView(people) })
    for (const input of ['Sam Smith', 'sam', 'Ta', 'Tam1']) {
      const expected = resolvePersonReference(input, { directory: whole })
      const actual = resolvePersonReference(input, { directory: sql })
      expect(actual.status, input).toBe(expected.status)
      if (expected.status !== 'ambiguous' || actual.status !== 'ambiguous') {
        expect(actual, input).toEqual(expected)
        continue
      }
      expect(actual.via, input).toBe(expected.via)
      expect(actual.ids, input).toEqual(expected.ids.slice(0, personNameMatchLimit))
    }
  })
})
