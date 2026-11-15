import { describe, expect, it } from 'vitest'
import { noteRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { fileLinksSchemaSql, queryFileLinkers } from './fileLinks'

describe('file_links module', () => {
  it('declares one table and the (vault, to_path) index', () => {
    expect(fileLinksSchemaSql()).toHaveLength(2)
  })

  it('counts repeated links, flags images, and keys the row by the case-folded path', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [noteRecordFixture({ id: 'note_1', body: '![a](/Assets/X.png) [b](/assets/x.PNG)' })], '/vault')
    expect(queryFileLinkers(testReadModelDb(index), ['ASSETS/x.png'])).toEqual([
      { kind: 'note', id: 'note_1', field: 'body', toPath: 'assets/x.png', n: 2, isImage: true },
    ])
  })

  it('answers nothing for no paths and for URLs and anchors', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [noteRecordFixture({ id: 'note_1', body: '[a](https://x.test/a.png) [b](#top)' })], '/vault')
    const db = testReadModelDb(index)
    expect(queryFileLinkers(db, [])).toEqual([])
    expect(db.all('SELECT count(*) AS n FROM "file_links"')[0]?.n).toBe(0)
  })
})
