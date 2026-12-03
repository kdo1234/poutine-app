import { join } from 'node:path'
import { expect, it } from 'vitest'
import { windowsGitCoreEntries, windowsGitRemotePaths } from './remoteGit'

it('looks for PoutineGitRemote.exe', () => {
  expect(windowsGitCoreEntries.push).toBe('RemoteGitRelayTransport.pushMain')
  expect(windowsGitRemotePaths(['D:/repo'])).toContain(join('D:/repo', 'swift', 'PoutineGitCore', '.build', 'release', 'PoutineGitRemote.exe'))
  for (const build of ['Release-windows-x86_64', 'Debug-windows-x86_64']) {
    expect(windowsGitRemotePaths(['D:/repo'])).toContain(join('D:/repo', 'swift', 'PoutineGitCore', '.build', 'out', 'Products', build, 'PoutineGitRemote.exe'))
  }
})
