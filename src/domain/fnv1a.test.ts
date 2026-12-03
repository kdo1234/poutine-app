import { describe, expect, it } from 'vitest'
import { fnv1a32, fnv1a32Hex } from './fnv1a'
import { markdownContentHash } from './markdownRevision'
import { stableHash, vaultIdForPath } from './vaultPathIdentity'
import { evalPanelId } from '../eval/taskEvalPanelIds'

describe('fnv1a32', () => {
  it('matches the published 32-bit FNV-1a vectors', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5)
    expect(fnv1a32('a')).toBe(0xe40c292c)
    expect(fnv1a32('foobar')).toBe(0xbf9cf968)
    expect(fnv1a32Hex('')).toBe('811c9dc5')
    expect(fnv1a32Hex('foobar')).toBe('bf9cf968')
  })

  it('keeps every consumer format byte-identical', () => {
    expect(markdownContentHash('foobar')).toBe('bf9cf968')
    expect(stableHash('foobar')).toBe('1h5yxyg')
    expect(vaultIdForPath('/vaults/Alpha')).toBe('vault_nvnbbc')
    expect(vaultIdForPath('C:\\Vaults\\Work')).toBe(vaultIdForPath('C:/Vaults/Work'))
    expect(vaultIdForPath('c:/Vaults/Work')).toBe(vaultIdForPath('C:/Vaults/Work'))
    expect(evalPanelId('runs' as Parameters<typeof evalPanelId>[0], '/evals/x.json')).toBe('eval:runs:x.json-1juo7n6')
  })
})
