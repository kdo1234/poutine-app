import { describe, expect, it } from 'vitest'
import { learnResourceUrl } from './learnResourceUrl'

const page = 'http://localhost:5173/src/learn/kernel/kernel.worker.ts'

describe('learnResourceUrl', () => {
  it('resolves a root-relative Learn directory against the worker page', () => {
    expect(learnResourceUrl('/base/learn/', 'manifest.json', page).href).toBe('http://localhost:5173/base/learn/manifest.json')
    expect(learnResourceUrl('/base/learn/', 'python/lab.py', page).href).toBe('http://localhost:5173/base/learn/python/lab.py')
  })

  it('keeps an absolute Learn directory on its own origin', () => {
    expect(learnResourceUrl('http://127.0.0.1:9/learn/', 'snapshots/a.json', page).href).toBe('http://127.0.0.1:9/learn/snapshots/a.json')
  })
})
