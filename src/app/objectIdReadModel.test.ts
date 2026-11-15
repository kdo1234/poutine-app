// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createPageIdForTime, createTranscriptIdForTime } from '../domain/references'
import { createRandomPersonId } from '../domain/personIds'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { personRecordFixture } from '../test/recordFixtures'
import { loadedObjectIdTaken, unusedObjectId } from './objectIdReadModel'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'

describe('new object ids checked against the whole vault (through the reader, when the id is created)', () => {
  it('mints stamped page and transcript ids with a random part through the reader (W5)', async () => {
    const at = new Date(2026, 4, 10, 9, 30, 15)
    const index = await createSqliteIndex()
    const reader = testReadModelReader(index)
    const page = await unusedObjectId(reader, 'paper', () => createPageIdForTime(at, loadedObjectIdTaken().bind(null, 'paper')))
    const transcript = await unusedObjectId(reader, 'transcript', () => createTranscriptIdForTime(at, loadedObjectIdTaken().bind(null, 'transcript')))
    expect(page).toMatch(/^paper_260510_093015_[a-z0-9]{4}$/)
    expect(transcript).toMatch(/^transcript_260510_093015_[a-z0-9]{4}$/)
  })

  it('draws random ids until one is free in the whole vault, awaiting each answer', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [personRecordFixture({ id: 'person_taken01' })] })
    const reader = testReadModelReader(index)
    const candidates = ['person_taken01', 'person_free0001']
    await expect(unusedObjectId(reader, 'person', () => candidates.shift() ?? 'person_spare001')).resolves.toBe('person_free0001')
    expect(await unusedObjectId(reader, 'person', () => createRandomPersonId(loadedObjectIdTaken().bind(null, 'person')))).toMatch(/^person_[a-z0-9]{8}$/)
  })

  it('takes a candidate the read model cannot answer for (minting is not destructive: create-if-absent still guards the file)', async () => {
    const failing = fakeReadModelReader({ existingObjectIds: () => { throw new Error('index down') } })
    await expect(unusedObjectId(failing, 'person', () => 'person_unknown1')).resolves.toBe('person_unknown1')
    await expect(unusedObjectId(null, 'person', () => 'person_noreader')).resolves.toBe('person_noreader')
    expect(loadedObjectIdTaken((id) => id === 'person_inhand01')('person', 'person_inhand01')).toBe(true)
  })
})
