import { describe, expect, it } from 'vitest'
import { runDirBeside } from './runDir.mjs'

describe('runDirBeside', () => {
  const rules = 'rules/task-rules.md'
  const list = { '..': ['app', 'notes', 'run-folder'] }

  it('uses POUTINE_RUN_DIR and does not look beside the checkout', () => {
    expect(runDirBeside('/work/app', { env: { POUTINE_RUN_DIR: '/named/run' }, listDir: () => { throw new Error('listed') } })).toBe('/named/run')
  })

  it('uses the one sibling that holds the run rules', () => {
    const exists = (path) => path === `/work/${rules}`.replace('rules/task-rules.md', `run-folder/${rules}`) || path.endsWith(`/run-folder/${rules}`)
    expect(runDirBeside('/work/app', { env: {}, listDir: () => list['..'], exists })).toBe('/work/run-folder')
  })

  it('returns null when no sibling or more than one has the rules, or the parent cannot be read', () => {
    expect(runDirBeside('/work/app', { env: {}, listDir: () => ['app'], exists: () => false })).toBeNull()
    const exists = (path) => path.endsWith(`/${rules}`)
    expect(runDirBeside('/work/app', { env: {}, listDir: () => ['one', 'two'], exists })).toBeNull()
    expect(runDirBeside('/work/app', { env: {}, listDir: () => { throw new Error('missing') } })).toBeNull()
  })
})
