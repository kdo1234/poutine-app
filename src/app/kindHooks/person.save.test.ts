// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validatedObjectForWrite } from '../../services/chatToolWrite'
import { personRecordFixture } from '../../test/recordFixtures'
import { goldenNow, goldenVaultId } from '../../test/kindSaveGolden'
import { bindVaultDeletedLocally } from '../../services/localObjectMergeHints'
import { kindSaveFields, saveKindPanel } from '../orchestrators/kindSave'
import { personSaveHooks } from './person.save'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'
import { settledSaveResult } from '../workspacePanelDraft'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(goldenNow) })
afterEach(() => { vi.useRealTimers(); bindVaultDeletedLocally(goldenVaultId, null) })

/** The panel's old route, frozen: namedDraftSaveByKind.person before D1e. */
function oldPersonRoute(personId: string, _panel: unknown, d: { renamePerson: (request: { personId?: string; firstName?: string; lastName?: string }) => unknown }, draftField: (key: string, field: string, fallback: unknown) => unknown) {
  const textDraft = (field: string) => {
    const value = draftField(personId, field, undefined)
    return typeof value === 'string' ? value : undefined
  }
  const firstName = textDraft('firstName')
  const lastName = textDraft('lastName')
  const savedPanelId = d.renamePerson({
    personId: personId || undefined,
    ...(firstName !== undefined ? { firstName } : {}),
    ...(lastName !== undefined ? { lastName } : {}),
  })
  return settledSaveResult(savedPanelId, (id) => (typeof id === 'string' && id) || undefined)
}

// ---- person: the route is the old named save, moved. The hand save behind it is unchanged. ----

describe('person: the route asks for the same save as the old panel route', () => {
  const panel = { id: 'person:person_a', vaultId: 'v', type: 'person', personId: 'person_a', draftName: 'Opening' } as never
  const cases: Array<[string, Record<string, unknown>, string | false | Promise<string | false>]> = [
    ['both names', { firstName: 'Alex', lastName: 'B' }, 'person:person_a'],
    ['first only', { firstName: 'Alex' }, 'person:person_a'],
    ['non-text drafts are ignored', { firstName: 7 }, 'person:person_a'],
    ['a minted id re-keys', {}, 'person:person_new'],
    ['refused', {}, false],
    ['resolves later', {}, Promise.resolve('person:person_new')],
  ]
  it.each(cases)('%s', async (_name, drafts, answer) => {
    const asked: unknown[][] = []
    const renamePerson = (request: unknown) => { asked.push(['ask', request]); return answer }
    const draftField = (key: string, field: string, fallback: unknown) => { asked.push(['read', key, field]); return field in drafts ? drafts[field] : fallback }
    const oldResult = oldPersonRoute('person_a', panel, { renamePerson }, draftField)
    const oldAsked = asked.splice(0)
    const newResult = saveKindPanel(assembleKindSaveSpec('person', personSaveHooks, { renamePerson: renamePerson as never }, { records: [], draftField }), 'person_a', panel, { loadedRecord: () => undefined, save: () => undefined, draftField })
    expect(asked.filter((entry) => entry[0] === 'ask')).toEqual(oldAsked.filter((entry) => entry[0] === 'ask'))
    expect(asked.filter((entry) => entry[0] === 'read' && entry[1] === 'person_a').map((entry) => entry[2])).toEqual(['firstName', 'lastName'])
    const settle = async (value: unknown) => { try { return await value } catch (error) { return `rejected: ${(error as Error).message}` } }
    expect(await settle(newResult)).toEqual(await settle(oldResult))
  })
  it('the field list', () => expect(kindSaveFields('person')).toEqual([{ key: 'firstName', type: 'text', trim: true }, { key: 'lastName', type: 'text', trim: true }, { key: 'favorite', type: 'boolean' }]))
})

describe('person: machine fields', () => {
  it('a machine person field saves from a chat tool but never from a draft', () => {
    const machine = ['emails', 'primaryEmail', 'phones', 'organization', 'jobTitle', 'mergedIds', 'external']
    expect(kindSaveFields('person').map((field) => field.key).filter((key) => machine.includes(key))).toEqual([])
    const person = personRecordFixture({ id: 'person_260101_aaaa', firstName: 'Alex', lastName: 'B' })
    const written = validatedObjectForWrite('person', { ...person, emails: ['a@example.com'], primaryEmail: 'a@example.com' } as never, goldenNow.toISOString()) as unknown as { emails?: string[] }
    expect(written.emails).toEqual(['a@example.com'])
  })
})
