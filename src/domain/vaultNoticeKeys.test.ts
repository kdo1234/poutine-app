import { describe, expect, it } from 'vitest'
import { vaultReadErrorNoticeKey, vaultReadErrorNoticePrefix } from './vaultNoticeKeys'

describe('vault notice keys', () => {
  it('keys a read error by the vault root (a trailing slash is the same vault) and the file path', () => {
    expect(vaultReadErrorNoticePrefix('/vault/')).toBe(vaultReadErrorNoticePrefix('/vault'))
    expect(vaultReadErrorNoticeKey('/vault/', 'task/a.toml')).toBe('vault-read:/vault:task/a.toml')
  })
})
