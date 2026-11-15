import { objectSchemas, type ObjectFieldSchema } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { seededRandom, type SeededRandom } from '../domain/seededRandom'
import { errorMessage } from '../domain/errors.ts'
import { at } from './at';

/**
 * The vault round-trip property (VF1): objects of every kind with hostile field values (DEL, a
 * `+++` line, trailing newlines, quotes and backslashes, integers past 2^53), generated from a
 * fixed seed. Every object the writer accepts must read back (no unreadable file) and save again
 * to the same bytes (stable after one save); the writer may refuse an object, never write it
 * unreadable.
 */

const hostileTexts = [
  'plain words',
  'a\u007fb',
  'first line\n+++\nafter the fence',
  'only a trailing newline\n',
  'two lines\nand trailing spaces   \n\n',
  'quote " and backslash \\ and tab \t',
  '  padded  ',
  '"""triple quotes"""',
  'emoji \u{1F600} and accents café',
  '+++',
]
const hostileNumbers = [0, 7, -3, 2.5, 2 ** 53 - 1, 2 ** 60, -(2 ** 60)]

function idText(random: SeededRandom) {
  return Array.from({ length: 8 }, () => random.pick([...'abcdefghijklmnopqrstuvwxyz0123456789'])).join('')
}

function fieldValue(random: SeededRandom, field: ObjectFieldSchema): unknown {
  switch (field.type) {
    case 'string':
    case 'text':
      return random.pick(hostileTexts)
    case 'number':
      return random.pick(hostileNumbers)
    case 'boolean':
      return random.chance(0.5)
    case 'date':
      return '2026-10-24'
    case 'datetime':
      return '2026-10-24T12:00:00.000Z'
    case 'enum':
      return field.enumValues?.length ? random.pick(field.enumValues) : undefined
    case 'string[]':
      return [random.pick(hostileTexts), random.pick(hostileTexts)]
    default:
      return undefined
  }
}

export type VaultRoundTripResult = { objects: number; refused: number; failures: string[] }

export function vaultRoundTripFailures(count = 1000, seed = 20261024): VaultRoundTripResult {
  const random = seededRandom(seed)
  const kinds = Object.keys(objectSchemas) as ObjectKind[]
  const failures: string[] = []
  let refused = 0
  for (let index = 0; index < count; index += 1) {
    const kind = at(kinds, index % kinds.length)
    const schema = objectSchemas[kind]
    const object: Record<string, unknown> = {}
    for (const field of schema.fields) {
      if (field.type === 'id') object[field.key] = field.key === 'id' ? `${field.idPrefix ?? kind}_${idText(random)}` : undefined
      else object[field.key] = fieldValue(random, field)
    }
    let first: string
    try {
      first = serializeWorkspaceObject(kind, object as unknown as WorkspaceObject, { preserveUnknownFrom: null })
    } catch (error) {
      // The one value the format cannot hold is an integer past 2^53; refusing anything else
      // means the writer could not write an ordinary object.
      const message = errorMessage(error)
      if (/number too large/u.test(message)) refused += 1
      else failures.push(`${kind} #${index} (refused): ${message}`)
      continue
    }
    try {
      const second = serializeWorkspaceObject(kind, parseWorkspaceObjectForKind(first, kind), { preserveUnknownFrom: null })
      if (second !== first) failures.push(`${kind} #${index} (unstable): the second save wrote other bytes`)
    } catch (error) {
      failures.push(`${kind} #${index} (unreadable): ${errorMessage(error)}`)
    }
  }
  return { objects: count, refused, failures }
}
