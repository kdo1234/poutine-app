import { describe, expect, it } from 'vitest'
import { joinVaultPath, slashPath } from '../../domain/vaultPathIdentity'
import { indexPathFolder } from './platform'

const joinIndexed = (folder: string, name: string) => joinVaultPath(slashPath(folder), slashPath(name))

describe('index paths (PORT-1)', () => {
  it('joins with / and treats \\ as the same separator', () => {
    expect(joinIndexed('/vault/', '/note/a.md')).toBe('/vault/note/a.md')
    expect(joinIndexed('C:\\vault\\', 'note\\a.md')).toBe('C:/vault/note/a.md')
    expect(joinIndexed('/vault', '')).toBe('/vault/')
  })

  it('takes the folder after normalizing slashes', () => {
    expect(indexPathFolder('/vault/note/a.md')).toBe('/vault/note')
    expect(indexPathFolder('C:\\vault\\note\\a.md')).toBe('C:/vault/note')
    expect(indexPathFolder('a.md')).toBe('/')
  })
})
