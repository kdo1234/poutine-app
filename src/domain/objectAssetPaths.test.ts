import { describe, expect, it } from 'vitest'
import { objectAssetParentDir, objectAssetRelativeDirs } from './objectAssetPaths'

// RULE-1: the layout is the kind's assetDirectory (else `<kind>/assets` for a
// hasAssets kind); the Swift capture target's CaptureRecordSchemas reads the same values.
describe('object asset folders', () => {
  it('derives each kind\'s asset folder from its schema', () => {
    expect(objectAssetParentDir('source')).toBe('assets')
    expect(objectAssetParentDir('note')).toBe('note/assets')
    expect(objectAssetParentDir('task')).toBeNull()
  })

  it('names one folder per object', () => {
    expect(objectAssetRelativeDirs('source', 'source_a')).toEqual(['assets/source_a'])
    expect(objectAssetRelativeDirs('note', 'note_a')).toEqual(['note/assets/note_a'])
    expect(objectAssetRelativeDirs('task', 'task_a')).toEqual([])
  })
})
