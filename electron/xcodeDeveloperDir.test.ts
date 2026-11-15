import { describe, expect, it } from 'vitest'
import { xcodeDeveloperEnv } from './xcodeDeveloperDir'

describe('xcodeDeveloperEnv', () => {
  it('points xcrun at the system Xcode, else one in ~/Applications, else leaves the choice to xcrun', () => {
    const installed = (paths: string[]) => (path: string) => paths.includes(path)
    expect(xcodeDeveloperEnv(installed(['/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild']), '/Users/me'))
      .toEqual({ DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' })
    expect(xcodeDeveloperEnv(installed(['/Users/me/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild']), '/Users/me'))
      .toEqual({ DEVELOPER_DIR: '/Users/me/Applications/Xcode.app/Contents/Developer' })
    expect(xcodeDeveloperEnv(installed([]), '/Users/me')).toEqual({})
  })
})
