// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import { runKindSave } from './kindSave'
import { defaultKindSaveSpec } from './kindSaveSpec'
import type { StudyRecord } from '../../domain/types'

/** A study whose `slug` and `state` were out of shape in the file (FR33): the read showed stand-ins. */
function invalidStudy(): StudyRecord {
  const blank = createBlankObjectRecord('study') as StudyRecord
  return {
    ...blank,
    slug: 'a-study',
    invalidFields: { slug: { message: 'Slug is bad.', shown: 'a-study' }, state: { message: 'State is bad.', shown: blank.state } },
  } as StudyRecord
}

async function saveWith(record: StudyRecord, drafts: Record<string, unknown>) {
  const draftField = (_key: string, field: string, fallback: unknown) => (field in drafts ? drafts[field] : fallback)
  const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
  const spec = defaultKindSaveSpec('study', { records: [record], draftField })
  await runKindSave(spec, record, { workspaceReady: true, sessionVaultId: undefined, records: [record], draftField, saveObjectMutation, showAppError: vi.fn() })
  const request = (saveObjectMutation.mock.calls[0] as unknown as [{ object: StudyRecord }] | undefined)?.[0]
  return request?.object
}

describe('a save drops the invalid mark of an edited field (FR33)', () => {
  it('the user picks the stand-in itself: the mark is gone', async () => {
    const saved = await saveWith(invalidStudy(), { state: invalidStudy().state })
    expect(saved).toBeDefined()
    expect(Object.keys(saved?.invalidFields ?? {})).toEqual(['slug'])
  })
  it('an untouched invalid field keeps its mark', async () => {
    const saved = await saveWith(invalidStudy(), {})
    expect(Object.keys(saved?.invalidFields ?? {})).toEqual(['slug', 'state'])
  })
  it('another field edit does not clear it', async () => {
    const saved = await saveWith(invalidStudy(), { notebook: 'hello' })
    expect(Object.keys(saved?.invalidFields ?? {})).toEqual(['slug', 'state'])
  })
})
