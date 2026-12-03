import { join } from 'node:path'
import { expect, it } from 'vitest'
import { linuxPythonArchiveExtract } from './pythonExtract'

it('extracts CPython with GNU tar', () => {
  expect(linuxPythonArchiveExtract('/tmp/cpython.tgz', '/opt/py')).toEqual({
    command: '/usr/bin/tar',
    args: ['-xzf', '/tmp/cpython.tgz', '-C', '/opt/py'],
    python: join('python', 'bin', 'python3'),
  })
})
