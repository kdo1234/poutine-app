import { describe, expect, it } from 'vitest'
import { checkCommands, generateCommands, kindOf, missingCodeFiles } from './kind-new.mjs'

describe('kind:new', () => {
  it('kindOf reads the kind', () => {
    expect(kindOf('kind = "bookmark"\n')).toBe('bookmark')
  })

  it('kindOf refuses a missing or uppercase kind', () => {
    expect(() => kindOf('label = "Bookmark"\n')).toThrow(/lowercase name/u)
    expect(() => kindOf('kind = "Bookmark"\n')).toThrow(/lowercase name/u)
  })

  it('missingCodeFiles lists only absent files', () => {
    const code = {
      app: 'src/app/kindHooks/bookmark.app.ts',
      ui: 'src/app/kindHooks/bookmark.ui.ts',
      modules: ['src/app/bookmark.ts', 'src/present.ts'],
    }
    expect(missingCodeFiles(code, (file) => file !== 'src/app/bookmark.ts')).toEqual(['src/app/bookmark.ts'])
  })

  it('missingCodeFiles of a plain kind is empty', () => {
    expect(missingCodeFiles(undefined, () => false)).toEqual([])
  })

  it('generate commands include the config, merge-bundle and index-bundle steps in order', () => {
    expect(generateCommands.map(([, args]) => args[1])).toEqual(['config:generate', 'merge-bundle:generate', 'index-bundle:generate'])
  })

  it('check commands include config:check and tsc', () => {
    expect(checkCommands).toContainEqual(['npx', ['tsc', '-b']])
    expect(checkCommands).toContainEqual(['npm', ['run', 'config:check']])
    expect(checkCommands).toContainEqual(['npm', ['run', 'generated:check']])
    expect(checkCommands).toContainEqual(['npm', ['run', 'rules:check']])
  })
})
