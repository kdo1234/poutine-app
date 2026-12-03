import { expect, it } from 'vitest'
import { workerThreadPort } from './remoteGitCall'

it('runs only inside a worker thread', () => {
  const port = { name: 'pipe' }
  expect(workerThreadPort(port)).toBe(port)
  expect(() => workerThreadPort(null)).toThrow('remoteGitCallWorker runs as a worker thread.')
})
