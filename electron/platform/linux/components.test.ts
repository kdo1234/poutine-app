import { expect, it } from 'vitest'
import { linuxPythonRuntimeLockPath, linuxToolHint, linuxToolPaths } from './components'

it('keeps Linux tool paths off the Mac layout', () => {
  expect(linuxToolPaths().git).toEqual(['/usr/bin/git', '/usr/local/bin/git'])
  expect(linuxToolPaths()['whisper-cpp'][0]).toContain('whisper-cli')
  expect(linuxToolHint('git')).toBe('Install it at /usr/bin/git.')
  expect(linuxPythonRuntimeLockPath).toBe('electron/platform/linux/cpython-aarch64.lock.json')
})
