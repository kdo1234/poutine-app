import { describe, expect, it } from 'vitest'
import { normalizeWorkspaceObject } from './objectSchemas'
import { sourceRecordFixture } from '../test/recordFixtures'
import { canonicalizeSourceUri, sourceAssetRoot, sourceIdForPdfHash, sourceDisplayTitle, sourceIdForWebUri } from './sources'

describe('sources', () => {
  it("a new source's title isn't its id", () => {
    expect(sourceDisplayTitle({ name: '', uri: '' } as Parameters<typeof sourceDisplayTitle>[0])).toBe('New source')
  })

  it('canonicalizes web URIs before deriving deterministic source ids', () => {
    const canonical = canonicalizeSourceUri('HTTPS://WWW.GitHub.com/AntoineZambelli/forge/?utm_source=test&b=2&a=1#readme')

    expect(canonical).toBe('https://www.github.com/AntoineZambelli/forge?a=1&b=2#readme')
    expect(sourceIdForWebUri(canonical)).toMatch(/^source_github_com_[a-f0-9]{8}$/)
  })

  it('keys a hash-routed web app on the full URL, and refuses non-web addresses plainly (FR15)', () => {
    expect(sourceIdForWebUri('https://app.example.com/#/doc/1')).not.toBe(sourceIdForWebUri('https://app.example.com/#/doc/2'))
    expect(sourceIdForWebUri('https://app.example.com/a b')).toMatch(/^source_app_example_com_/)
    for (const address of ['file:///Users/example/notes.html', 'javascript:alert(1)']) {
      expect(() => sourceIdForWebUri(address)).toThrow(/Only web pages/u)
    }
    expect(() => sourceIdForWebUri('not a url')).toThrow(/not a web page address/u)
  })

  it('derives PDF source ids from content hash and stores assets under the source id', () => {
    expect(sourceIdForPdfHash('A81F93C2abcdef')).toBe('source_pdf_a81f93c2')
    expect(sourceAssetRoot('source_pdf_a81f93c2')).toBe('assets/source_pdf_a81f93c2')
  })

  it('keeps the file-link fields, accepts media types text and other, and refuses the old file value (sources replace attachments, decision Q1)', () => {
    const base = { ...sourceRecordFixture({ id: 'source_file_a', name: 'Receipt', originalFileName: 'receipt.zip', byteSize: 2048, taskId: 'task_a1b2c3d4', chatId: 'chat_261109_120000_ab12', people: ['person_a1b2c3d4'] }) }
    for (const mediaType of ['text', 'other']) {
      expect(normalizeWorkspaceObject('source', { ...base, mediaType })).toMatchObject({ mediaType, byteSize: 2048, taskId: 'task_a1b2c3d4', chatId: 'chat_261109_120000_ab12', people: ['person_a1b2c3d4'] })
    }
    expect(() => normalizeWorkspaceObject('source', { ...base, mediaType: 'file' })).toThrow()
  })
})
