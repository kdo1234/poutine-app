import { delimiter, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { firstAvailableCommand, toolSearchPath } from './commandCandidates'

const home = '/Users/me'

describe('command candidates', () => {
  it('looks in the user, Homebrew and system bins before the bare name', () => {
    const looked: string[] = []
    firstAvailableCommand('ffmpeg', (path) => { looked.push(path); return false }, home)
    expect(looked).toEqual([
      '/Users/me/.local/bin/ffmpeg',
      '/opt/homebrew/bin/ffmpeg',
      '/usr/local/bin/ffmpeg',
      '/usr/bin/ffmpeg',
      '/bin/ffmpeg',
      'ffmpeg',
    ])
  })

  it('picks the first installed candidate, else leaves the bare name to PATH', () => {
    expect(firstAvailableCommand('ffmpeg', (path) => path === '/usr/local/bin/ffmpeg', home)).toBe('/usr/local/bin/ffmpeg')
    expect(firstAvailableCommand('ffmpeg', () => false, home)).toBe('ffmpeg')
  })

  it('joins PATH with the platform delimiter and keeps a Windows entry whole (WN9)', () => {
    expect(toolSearchPath('/already', home).split(delimiter)).toEqual([
      `${home}/.local/bin`,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/already',
    ])
    expect(toolSearchPath('', home).endsWith(delimiter)).toBe(false)
    const windows = toolSearchPath('C:\\Windows\\System32', home, win32.delimiter)
    expect(windows.endsWith(';C:\\Windows\\System32')).toBe(true)
    expect(windows.split(win32.delimiter).filter((part) => part.includes('\\'))).toEqual(['C:\\Windows\\System32'])
  })
})
