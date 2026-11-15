import { describe, expect, it } from 'vitest'
import { createSecurityPostureProbe, parseDiskutilInfo, parseFdesetupStatus } from './securityPosture'

describe('parseFdesetupStatus', () => {
  it('parses FileVault on', () => {
    expect(parseFdesetupStatus('FileVault is On.\n')).toEqual({ state: 'on', detail: 'FileVault is On.' })
  })

  it('parses FileVault off', () => {
    expect(parseFdesetupStatus('FileVault is Off.\n')).toEqual({ state: 'off', detail: 'FileVault is Off.' })
  })

  it('treats deferred enablement as on', () => {
    const output = 'FileVault is Off, but will be enabled after the next restart.'
    expect(parseFdesetupStatus(output).state).toBe('on')
  })

  it('treats encryption in progress as on', () => {
    const output = 'FileVault is On.\nEncryption in progress: Percent completed = 42'
    expect(parseFdesetupStatus(output)).toEqual({ state: 'on', detail: output })
  })

  it('treats decryption in progress as off', () => {
    const output = 'FileVault is On.\nDecryption in progress: Percent completed = 10'
    expect(parseFdesetupStatus(output).state).toBe('off')
  })

  it('returns unknown for empty or unrecognized output', () => {
    expect(parseFdesetupStatus('').state).toBe('unknown')
    expect(parseFdesetupStatus('Error: not authorized').state).toBe('unknown')
  })
})

describe('parseDiskutilInfo', () => {
  const internalEncrypted = [
    '   Device Identifier:         disk3s1',
    '   Volume Name:               Macintosh HD - Data',
    '   Mount Point:               /System/Volumes/Data',
    '   FileVault:                 Yes',
    '   Encrypted:                 Yes',
    '   Device Location:           Internal',
  ].join('\n')

  const externalUnencrypted = [
    '   Device Identifier:         disk4s2',
    '   Volume Name:               BackupDrive',
    '   Mount Point:               /Volumes/BackupDrive',
    '   Encrypted:                 No',
    '   Device Location:           External',
  ].join('\n')

  it('parses internal encrypted volume', () => {
    expect(parseDiskutilInfo(internalEncrypted)).toEqual({
      known: true,
      encrypted: true,
      internal: true,
      volumeName: 'Macintosh HD - Data',
    })
  })

  it('parses external unencrypted volume', () => {
    expect(parseDiskutilInfo(externalUnencrypted)).toEqual({
      known: true,
      encrypted: false,
      internal: false,
      volumeName: 'BackupDrive',
    })
  })

  it('falls back to the older Internal field and FileVault field', () => {
    const older = ['   Volume Name:  Data', '   FileVault:    No', '   Internal:     Yes'].join('\n')
    expect(parseDiskutilInfo(older)).toEqual({ known: true, encrypted: false, internal: true, volumeName: 'Data' })
  })

  it('returns known:false for unparseable output', () => {
    expect(parseDiskutilInfo('')).toEqual({ known: false })
    expect(parseDiskutilInfo('Unable to find disk')).toEqual({ known: false })
  })
})

describe('createSecurityPostureProbe', () => {
  function makeDeps(overrides: {
    platform?: NodeJS.Platform
    outputs?: Record<string, { code: number; stdout: string; stderr: string }>
    vaultPath?: string
  } = {}) {
    const calls: string[] = []
    return {
      calls,
      deps: {
        platform: overrides.platform ?? ('darwin' as NodeJS.Platform),
        runCommand: (command: string, args: string[]) => {
          calls.push([command, ...args].join(' '))
          const result = overrides.outputs?.[command] ?? { code: 1, stdout: '', stderr: 'not found' }
          return Promise.resolve(result)
        },
        currentVaultPath: () => Promise.resolve(overrides.vaultPath ?? '/Users/test/Vault'),
      },
    }
  }

  it('reports FileVault and volume info on darwin', async () => {
    const { deps } = makeDeps({
      outputs: {
        fdesetup: { code: 0, stdout: 'FileVault is On.\n', stderr: '' },
        diskutil: { code: 0, stdout: '   Encrypted: Yes\n   Device Location: Internal\n   Volume Name: Data\n', stderr: '' },
      },
    })
    const probe = createSecurityPostureProbe(deps)
    const result = await probe.probeSecurityPosture()
    expect(result.fileVault).toBe('on')
    expect(result.vaultVolume).toEqual({ known: true, encrypted: true, internal: true, volumeName: 'Data' })
    expect(result.vaultPath).toBe('/Users/test/Vault')
  })

  it('degrades to unknown when probes fail', async () => {
    const { deps } = makeDeps({ outputs: {} })
    const probe = createSecurityPostureProbe(deps)
    const result = await probe.probeSecurityPosture()
    expect(result.fileVault).toBe('unknown')
    expect(result.vaultVolume).toEqual({ known: false })
  })

  it('runs nothing on non-darwin platforms', async () => {
    const { calls, deps } = makeDeps({ platform: 'win32' })
    const probe = createSecurityPostureProbe(deps)
    const result = await probe.probeSecurityPosture()
    expect(result.fileVault).toBe('unknown')
    expect(calls).toEqual([])
  })

  it('skips diskutil when no vault path is configured', async () => {
    const { calls, deps } = makeDeps({ vaultPath: '', outputs: { fdesetup: { code: 0, stdout: 'FileVault is Off.', stderr: '' } } })
    const probe = createSecurityPostureProbe(deps)
    const result = await probe.probeSecurityPosture()
    expect(result.fileVault).toBe('off')
    expect(calls).toEqual(['fdesetup status'])
  })
})
