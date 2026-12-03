import { describe, expect, it } from 'vitest'
import { fileUrlForAbsolutePath, joinVaultPath, pathBaseName, pathEscapesVault, pathInside, pathParentDir, pathSegments, resolveUnderPath } from './vaultPathIdentity'

describe('joinVaultPath (CH8)', () => {
  it.each([
    ['/vault', 'note/a.md', '/vault/note/a.md'],
    ['/vault/', 'note/a.md', '/vault/note/a.md'],
    ['/vault//', '/note/a.md', '/vault/note/a.md'],
    ['/vault', '/note/a.md', '/vault/note/a.md'],
    ['/vault', '', '/vault/'],
    ['/vault/', '', '/vault/'],
    ['', 'note/a.md', '/note/a.md'],
    ['/vault', 'note/', '/vault/note/'],
    ['/', 'a.md', '/a.md'],
  ])('joins %j and %j as %j', (root, rel, expected) => {
    expect(joinVaultPath(root, rel)).toBe(expected)
  })
})

describe('pathBaseName (CH8)', () => {
  it.each([
    ['/vault/note/a.md', 'a.md'],
    ['a.md', 'a.md'],
    ['/vault/note/', 'note'],
    ['/vault//a.md', 'a.md'],
    ['/a.md', 'a.md'],
    ['/', '/'],
    ['', ''],
  ])('names %j as %j', (path, expected) => {
    expect(pathBaseName(path)).toBe(expected)
  })
})

describe('pathEscapesVault (CH8)', () => {
  it.each([
    ['../outside.txt', true],
    ['/../outside.txt', true],
    ['foo/../../etc', true],
    ['foo\\..\\secret', true],
    ['.poutine/runtime/queued-approvals.json', false],
    ['..hidden/a.md', false],
  ])('reads %j as escape %j', (path, expected) => {
    expect(pathEscapesVault(path)).toBe(expected)
  })
})

describe('pathInside (CH8)', () => {
  it('returns the segments strictly under a folder', () => {
    expect(pathInside('/vault/note/assets/note_12345678/image.webp', '/vault/note')).toEqual(['assets', 'note_12345678', 'image.webp'])
    expect(pathInside('/vault/notebook/a.md', '/vault/note')).toBeNull()
    expect(pathInside('/vault/note', '/vault/note')).toBeNull()
    expect(pathSegments('a//b/')).toEqual(['a', 'b'])
  })
})

describe('fileUrlForAbsolutePath (PORT-1)', () => {
  it('encodes a hash or question mark inside the path', () => {
    expect(fileUrlForAbsolutePath('/vault/note/assets/note_12345678/image#1?.webp')).toBe('file:///vault/note/assets/note_12345678/image%231%3F.webp')
  })
})

describe('pathParentDir (CH8)', () => {
  it.each([
    ['/vault/note/a.md', '/vault/note'],
    ['note/a.md', 'note'],
    ['/a.md', ''],
    ['a.md', ''],
    ['/vault/note/', '/vault/note'],
    ['', ''],
  ])('takes the folder of %j as %j', (path, expected) => {
    expect(pathParentDir(path)).toBe(expected)
  })
})

describe('resolveUnderPath (PORT-1)', () => {
  it('keeps a POSIX base slash-separated and folds ..', () => {
    expect(resolveUnderPath('/work/app', '..', 'run-folder')).toBe('/work/run-folder')
    expect(resolveUnderPath('/cache/swift-build', 'PoutineGitCore')).toBe('/cache/swift-build/PoutineGitCore')
  })

  it('keeps a Windows base backslash-separated and folds ..', () => {
    expect(resolveUnderPath('C:\\work\\app', '..', 'run')).toBe('C:\\work\\run')
    expect(resolveUnderPath('D:\\cache', 'pkg')).toBe('D:\\cache\\pkg')
  })
})
