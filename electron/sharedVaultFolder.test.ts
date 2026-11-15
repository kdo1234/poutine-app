import { describe, expect, it } from 'vitest'
import { freeSharedVaultTarget, sharedVaultFolderName } from './sharedVaultFolder'

describe('sharedVaultFolderName', () => {
  it('names the folder after the repository', () => {
    expect(sharedVaultFolderName('https://gitlab.example.com/poutine-test/team.git')).toBe('team')
    expect(sharedVaultFolderName('https://github.com/k/ana-ben/')).toBe('ana-ben')
    expect(sharedVaultFolderName('/Volumes/NAS/vault.git')).toBe('vault')
  })

  it('falls back when the address has no usable name', () => {
    expect(sharedVaultFolderName('https://host/../')).toBe('Shared vault')
    expect(sharedVaultFolderName('')).toBe('Shared vault')
  })
})

describe('freeSharedVaultTarget', () => {
  it('takes the first name not in use', () => {
    const taken = new Set(['/p/team', '/p/team 2'])
    expect(freeSharedVaultTarget('/p', 'team', (path) => taken.has(path))).toBe('/p/team 3')
    expect(freeSharedVaultTarget('/p', 'solo', () => false)).toBe('/p/solo')
  })
})

describe('sharedVaultFolderName query, fragment and slashes', () => {
  it.each([
    ['https://host/g/team.git?ref=x#frag', 'team'],
    ['https://host/g/team/', 'team'],
    ['https://host/g/team.git///', 'team'],
    ['  https://host/g/team#a?b  ', 'team'],
    ['https://host/a?x\nb/team', 'team'],
    ['https://host/a/team?x\nb', 'teamxb'],
  ])('names %j as %s', (url, name) => {
    expect(sharedVaultFolderName(url)).toBe(name)
  })

  it('handles a long run of question marks', () => {
    expect(sharedVaultFolderName(`https://host/g/team${'?'.repeat(200_000)}\n`)).toBe('team')
  })
})
