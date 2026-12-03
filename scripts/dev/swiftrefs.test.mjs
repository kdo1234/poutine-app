import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { socketSandbox, tool } from './daemon-test-helpers.mjs'

const swiftrefs = (args, env) => tool('swiftrefs').run(args, env)

// Argument handling only: a real sourcekit-lsp query is the slow test in swiftrefs.slow.test.mjs.
describe('swiftrefs arguments', () => {
  it('prints usage and exits 64 without a symbol', () => {
    const r = swiftrefs([])
    expect(r.status).toBe(64)
    expect(r.stderr).toContain('usage: swiftrefs <Symbol>')
  })

  it.each([
    [['--find'], 'usage: swiftrefs'],
    [['--find', '('], 'is not a valid regular expression'],
    [['--find', '.*'], 'needs at least one letter, digit or _'],
  ])('refuses %j with exit 64 before starting a daemon', (args, message) => {
    const r = swiftrefs(args)
    expect(r.status).toBe(64)
    expect(r.stderr).toContain(message)
  })

  it('refuses ios/* packages with exit 64', () => {
    const r = swiftrefs(['Anything', '--package', 'ios/PoutineMobileCore'])
    expect(r.status).toBe(64)
    expect(r.stderr).toContain('ios/* packages need the iOS SDK')
  })
})

describe('swiftrefs startup progress', () => {
  const { sockDir, stopDaemons } = socketSandbox('swiftrefs-fake-')
  // The absent-program test starts its own daemon; a shared socket dir would hand the slow-start test an already-running one.
  const absent = socketSandbox('swiftrefs-absent-')
  afterAll(() => { stopDaemons(); absent.stopDaemons() })

  it('says sourcekit-lsp is not installed and does not index when that program is absent', () => {
    const missing = join(absent.sockDir, 'missing-sourcekit-lsp')
    const r = swiftrefs(['RestoreSymlinkWalk', '--package', 'swift/PoutineGitCore'], { POUTINE_SWIFTREFS_SOCK_DIR: absent.sockDir, POUTINE_SOURCEKIT_LSP: missing })
    expect(r.status).toBe(1)
    expect(r.stdout).toContain(`swiftrefs: sourcekit-lsp is not installed at ${missing}`)
    expect(r.stdout).not.toContain('definition:')
  })

  it('says what it waits for while a slow daemon starts', () => {
    const r = swiftrefs(['Anything', '--package', 'swift/NoSuchPackage'], { POUTINE_SWIFTREFS_SOCK_DIR: sockDir, POUTINE_SWIFTREFS_FAKE_STARTUP_MS: '3000', POUTINE_SWIFTREFS_PROGRESS_SECS: '1' })
    expect(r.stderr).toMatch(/starting sourcekit-lsp for swift\/NoSuchPackage, [1-3] s so far/)
  }, 30000)
})
