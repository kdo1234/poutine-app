import { delimiter, join, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { firstAvailableCommand, toolSearchPath } from './commandCandidates'
import { hostPlatform } from './platform/host'
import { windowsToolPaths } from './platform/win32/components'

const home = '/Users/me'

describe('command candidates', () => {
  it('looks in the user, Homebrew and system bins before the bare name', () => {
    const looked: string[] = []
    firstAvailableCommand('ffmpeg', (path) => { looked.push(path); return false }, home, 'darwin')
    expect(looked).toEqual([
      join(home, '.local/bin', 'ffmpeg'),
      '/opt/homebrew/bin/ffmpeg',
      '/usr/local/bin/ffmpeg',
      '/usr/bin/ffmpeg',
      '/bin/ffmpeg',
      'ffmpeg',
    ])
  })

  it('picks the first installed candidate, else leaves the bare name to PATH', () => {
    expect(firstAvailableCommand('ffmpeg', (path) => path === '/usr/local/bin/ffmpeg', home, 'darwin')).toBe('/usr/local/bin/ffmpeg')
    expect(firstAvailableCommand('ffmpeg', () => false, home, 'darwin')).toBe('ffmpeg')
  })

  it('resolves ffmpeg.exe from the Windows tool path when that is the only binary present', () => {
    const exe = windowsToolPaths().ffmpeg[1]
    expect(exe?.endsWith('ffmpeg.exe')).toBe(true)
    const exists = (path: string) => path === exe
    expect(firstAvailableCommand('ffmpeg', exists, home, 'win32')).toBe(exe)
    expect(firstAvailableCommand('ffmpeg', (path) => path === exe || path === '/opt/homebrew/bin/ffmpeg', home, 'win32')).toBe(exe)
    expect(firstAvailableCommand('ffmpeg', (path) => path === '/opt/homebrew/bin/ffmpeg', home, 'darwin')).toBe('/opt/homebrew/bin/ffmpeg')
    if (hostPlatform() === 'win32') expect(firstAvailableCommand('ffmpeg', exists)).toBe(exe)
  })

  it('joins PATH with the platform delimiter and keeps a Windows entry whole (WN9)', () => {
    expect(toolSearchPath('/already', home).split(delimiter)).toEqual([
      join(home, '.local/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/already',
    ])
    expect(toolSearchPath('', home).endsWith(delimiter)).toBe(false)
    const windows = toolSearchPath('C:\\Windows\\System32', home, win32.delimiter)
    const parts = windows.split(win32.delimiter)
    expect(windows.endsWith(';C:\\Windows\\System32')).toBe(true)
    expect(parts.at(-1)).toBe('C:\\Windows\\System32')
    expect(parts).not.toContain('C:')
  })
})
