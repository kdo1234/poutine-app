import { join } from 'node:path'
import { expect, it } from 'vitest'
import { windowsPythonArchiveExtract } from './pythonExtract'

it('extracts CPython with Windows tar', () => {
  const extracted = windowsPythonArchiveExtract('C:\\py.tgz', 'C:\\dest')
  const root = process.env.SystemRoot || 'C:\\Windows'
  expect(extracted.command).toBe(join(root, 'System32', 'tar.exe'))
  expect(extracted.args).toEqual(['-xzf', 'C:\\py.tgz', '-C', 'C:\\dest'])
  expect(extracted.python).toBe(join('python', 'python.exe'))
})
