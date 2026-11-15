import { describe, expect, it } from 'vitest'
import { executableAssetPaths } from './assetExecuteBits'

const entry = (mode: string, path: string) => `${mode} blob 1234567890123456789012345678901234567890\t${path}\0`

describe('executableAssetPaths', () => {
  it('names the executable files under an assets folder and no other file', () => {
    const listing = [
      entry('100755', 'assets/attachments/attachment_1/run'),
      entry('100755', 'project/assets/tool'),
      entry('100644', 'assets/attachments/attachment_1/photo.png'),
      entry('100755', 'scripts/run.sh'),
      entry('100755', 'notes/assets'),
    ].join('')
    expect(executableAssetPaths(listing)).toEqual(['assets/attachments/attachment_1/run', 'project/assets/tool'])
  })
})
