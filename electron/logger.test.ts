import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { electronLogFilePath, electronLogFileTransportForTests, enableElectronTestLogIsolation, logRendererDiagnostic, mainLogFilePath, poutineElectronLogger, setElectronLogDirectory } from './logger'
import { runWithIpcOp } from './trustedIpc'
import { sizeRotatedLogRetention } from './persistedLog'

describe('electron log file', () => {
  const previousVitest = process.env.VITEST

  afterEach(() => {
    if (previousVitest === undefined) delete process.env.VITEST
    else process.env.VITEST = previousVitest
    setElectronLogDirectory('')
  })

  it('writes vitest logs under the temp dir and not under Library/Logs', () => {
    enableElectronTestLogIsolation()
    const file = electronLogFilePath()
    expect(mainLogFilePath()).toBe(file)
    expect(file.includes(join('Library', 'Logs'))).toBe(false)
    expect(file.startsWith(join(tmpdir(), 'poutine-test-logs', String(process.pid)))).toBe(true)
    poutineElectronLogger.info('test.log_isolation', { marker: 'isolated' })
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('test.log_isolation')
  })

  it('ignores the test log directory when VITEST is unset', () => {
    delete process.env.VITEST
    const profile = join(tmpdir(), 'poutine-profile-logs')
    setElectronLogDirectory(profile)
    enableElectronTestLogIsolation()
    expect(electronLogFilePath()).toBe(join(profile, 'main.log'))
  })

  it('names this boot and the peeled operation id on each entry', () => {
    enableElectronTestLogIsolation()
    const file = electronLogFilePath()
    poutineElectronLogger.info('test.boot_session', { marker: 'boot' })
    const plain = readFileSync(file, 'utf8')
    expect(plain).toContain('test.boot_session')
    expect(plain).toContain('bootSessionId')
    expect(plain).not.toContain('"op"')
    runWithIpcOp('op-1', () => poutineElectronLogger.info('test.operation', { marker: 'op' }))
    const withOp = readFileSync(file, 'utf8')
    expect(withOp).toContain('op-1')
  })

  it('writes a renderer diagnostic on the handler turn, keeping debug in the file', () => {
    enableElectronTestLogIsolation()
    const file = electronLogFilePath()
    runWithIpcOp('op-renderer', () => logRendererDiagnostic({
      category: 'vault',
      event: 'test.renderer_diagnostic',
      details: { level: 'debug', path: '/Users/example/notes/secret.toml' },
    }))
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('test.renderer_diagnostic')
    expect(text).toContain('op-renderer')
    expect(text).toContain('bootSessionId')
    expect(text).toContain("level: 'debug'")
    expect(text).not.toContain('[debug]')
    expect(text).not.toContain('secret.toml')
    expect(text).not.toContain('/Users/example')
    expect(text).toContain('[path:')
  })

  it('rotates main.log at its size limit into main.1.log and main.2.log (V6)', () => {
    enableElectronTestLogIsolation()
    const file = electronLogFilePath()
    const transport = electronLogFileTransportForTests()
    expect(transport.maxSize).toBe(sizeRotatedLogRetention.maxBytes)
    const maxSize = transport.maxSize
    transport.maxSize = 200
    try {
      for (let index = 0; index < 6; index += 1) poutineElectronLogger.info('test.log_rotation', { index, pad: 'x'.repeat(120) })
    } finally {
      transport.maxSize = maxSize
    }
    for (const name of ['main.1.log', 'main.2.log']) expect(existsSync(join(dirname(file), name))).toBe(true)
    expect(existsSync(join(dirname(file), 'main.old.log'))).toBe(false)
  })
})
