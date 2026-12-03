import { join } from 'node:path'
import { expect, it } from 'vitest'
import { linuxGitCoreEntries, linuxGitRemotePaths } from './remoteGit'

it('looks for PoutineGitRemote without an exe suffix', () => {
  expect(linuxGitCoreEntries.fetch).toBe('RemoteGitRelayTransport.fetchMain')
  expect(linuxGitRemotePaths(['/repo'])[0]).toBe(join('/repo', 'swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Release-linux-aarch64', 'PoutineGitRemote'))
})
