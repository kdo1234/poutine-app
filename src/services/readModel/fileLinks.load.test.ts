import { describe, expect, it } from 'vitest'
import { noteRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { queryFileLinkers } from './fileLinks'

// A 6,000-object vault, 20% of the notes linking files (docs/design/path-link-index.md, "Cost
// on a 6,000-object vault"): the link rows add a bounded share to a full rebuild, and a lookup
// by path is a point read.
const objectCount = 6000
const noteBody = (n: number, link: boolean) => `Meeting notes ${n}. `.repeat(40) + (link ? `\n![clip](../assets/clip_${n % 400}.png) [doc](../docs/File_${n % 200}.PDF)` : '')

function notes(link: boolean) {
  return Array.from({ length: objectCount }, (_, n) => noteRecordFixture({ id: `note_${String(n).padStart(8, '0')}`, body: noteBody(n, link && n % 5 === 0) }))
}

describe('file_links load (6,000 objects)', () => {
  it('adds a bounded cost to a full rebuild and answers a path lookup fast', () => {
    const timeRebuild = (link: boolean) => {
      const index = nodeTestIndex()
      const objects = notes(link)
      const start = performance.now()
      index.indexWorkspace([], [], objects, '/vault')
      return { index, ms: performance.now() - start }
    }
    const plain = timeRebuild(false)
    const linked = timeRebuild(true)
    const db = testReadModelDb(linked.index)
    expect(db.all('SELECT count(*) AS n FROM "file_links"')[0]?.n).toBe(2400)
    expect(testReadModelDb(plain.index).all('SELECT count(*) AS n FROM "file_links"')[0]?.n).toBe(0)
    console.info(`file_links load: rebuild ${plain.ms.toFixed(0)} ms without links, ${linked.ms.toFixed(0)} ms with (${(linked.ms - plain.ms).toFixed(0)} ms delta)`)
    expect(linked.ms - plain.ms).toBeLessThan(3000 + plain.ms * 0.5)
    const start = performance.now()
    for (let i = 0; i < 200; i += 1) expect(queryFileLinkers(db, [`Assets/Clip_${i}.png`]).length).toBe(i % 5 === 0 ? 15 : 0)
    const lookupMs = (performance.now() - start) / 200
    console.info(`file_links load: lookup ${lookupMs.toFixed(3)} ms`)
    expect(lookupMs).toBeLessThan(5)
  })
})
