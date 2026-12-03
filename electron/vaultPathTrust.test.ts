import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeFileAtomicSync } from './atomicWrite'
import { assertNotSymlink, isGitDirectorySegment, openNoFollow, pathHasGitDirectorySegment, readFileNoFollow, readFileTailNoFollow, realpathOfNearestExisting, regularFileExistsNoFollow, resolveTrustedFilePath, resolveTrustedFilePathReal, resolveTrustedVaultRoot, resolveTrustedVaultRootReal, UntrustedPathError } from './vaultPathTrust'
import { normalizeAgentRunPath } from './agentRunGit'
import tailCasesFile from '../shared/contracts/runtime-debug-log/tail-cases.json' with { type: 'json' }
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const keptTemp = useTempDirs('poutine-', { until: 'all' })

const roots = ['/Users/example/Vault']
const standalone = new Set(['/Users/example/Desktop/note.md'])

describe('resolveTrustedFilePath', () => {
  it('accepts files inside a trusted root and granted standalone files', () => {
    expect(resolveTrustedFilePath('/Users/example/Vault/note/a.md', roots, standalone)).toBe(resolve('/Users/example/Vault/note/a.md'))
    expect(resolveTrustedFilePath('/Users/example/Vault/.gitignore', roots, standalone)).toBe(resolve('/Users/example/Vault/.gitignore'))
    expect(resolveTrustedFilePath('/Users/example/Vault/notes.git.md', roots, standalone)).toBe(resolve('/Users/example/Vault/notes.git.md'))
    expect(resolveTrustedFilePath('/Users/example/Desktop/note.md', roots, standalone)).toBe(resolve('/Users/example/Desktop/note.md'))
  })

  it('rejects any .git segment below the root, in any case, including via ..', () => {
    for (const path of [
      '/Users/example/Vault/.git/config',
      '/Users/example/Vault/.GIT/hooks/post-commit',
      '/Users/example/Vault/.Git',
      '/Users/example/Vault/sub/.git/HEAD',
      '/Users/example/Vault/note/../.git/config',
    ]) {
      expect(() => resolveTrustedFilePath(path, roots, standalone), path).toThrow(/\.git/u)
    }
  })

  it('rejects a granted standalone file that sits inside a .git directory', () => {
    const granted = new Set(['/Users/example/Other/.git/config', '/Users/example/Other/.GIT/hooks/pre-commit'])
    for (const path of granted) expect(() => resolveTrustedFilePath(path, roots, granted), path).toThrow(/\.git/u)
  })

  it('rejects paths outside every trusted root and non-strings', () => {
    expect(() => resolveTrustedFilePath('/Users/example/Other/a.md', roots, standalone)).toThrow(/not trusted/u)
    expect(() => resolveTrustedFilePath('/Users/example/Vault/../Other/a.md', roots, standalone)).toThrow(/not trusted/u)
    expect(() => resolveTrustedFilePath(42, roots, standalone)).toThrow(/not trusted/u)
    expect(() => resolveTrustedFilePath('  ', roots, standalone)).toThrow(/not trusted/u)
  })

  it('refuses a trusted root itself, however written: a delete of it would take the whole vault (SEC-1)', () => {
    const nested = ['/Users/example/Vault', '/Users/example/Vault/inner-vault']
    for (const path of ['/Users/example/Vault', '/Users/example/Vault/', '/Users/example/Vault/note/..', '/Users/example/Vault/./']) {
      expect(() => resolveTrustedFilePath(path, roots, standalone), path).toThrow(/vault folder itself/u)
    }
    // A nested vault's root is refused too, though the outer vault contains it.
    expect(() => resolveTrustedFilePath('/Users/example/Vault/inner-vault', nested, standalone)).toThrow(/vault folder itself/u)
    // Granting a vault root as a standalone file grants nothing.
    expect(() => resolveTrustedFilePath('/Users/example/Vault', roots, new Set(['/Users/example/Vault']))).toThrow(/vault folder itself/u)
    expect(resolveTrustedFilePath('/Users/example/Vault/inner-vault/a.md', nested, standalone)).toBe(resolve('/Users/example/Vault/inner-vault/a.md'))
  })

  it('shares the .git segment rule with agent-run paths', () => {
    expect(isGitDirectorySegment('.GiT')).toBe(true)
    expect(isGitDirectorySegment('.gitignore')).toBe(false)
    expect(pathHasGitDirectorySegment('a\\.git\\config')).toBe(true)
    expect(normalizeAgentRunPath('.GIT/config')).toBeNull()
    expect(normalizeAgentRunPath('note/a.md')).toBe('note/a.md')
  })

  it('reads a long run of slashes, ending the path or not, in linear time', () => {
    const slashes = '/'.repeat(300_000)
    const started = performance.now()
    expect(normalizeAgentRunPath(`note/a.md${slashes}`)).toBe('note/a.md')
    expect(normalizeAgentRunPath(`note${slashes}a.md`)).toBeNull()
    expect(normalizeAgentRunPath(`./${slashes}x`)).toBe('x')
    expect(normalizeAgentRunPath(slashes)).toBeNull()
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('drops a leading ./ and trailing slashes from an agent-run path', () => {
    expect(normalizeAgentRunPath('./note/a.md///')).toBe('note/a.md')
    expect(normalizeAgentRunPath('note\\a.md/')).toBe('note/a.md')
    expect(normalizeAgentRunPath('///')).toBeNull()
    expect(normalizeAgentRunPath(`a${'/'.repeat(200_000)}`)).toBe('a')
  })

  it('refuses agent-run claim paths that git would read as pathspec magic', () => {
    for (const path of [':(glob)**', ':/', ':!note', ':(exclude)task', './:(top)']) {
      expect(normalizeAgentRunPath(path), path).toBeNull()
    }
    expect(normalizeAgentRunPath('note/a:b.md')).toBe('note/a:b.md')
  })
})

describe('resolveTrustedVaultRoot (SEC-1)', () => {
  it('accepts exactly a trusted root, normalized', () => {
    expect(resolveTrustedVaultRoot('/Users/example/Vault', roots)).toBe(resolve('/Users/example/Vault'))
    expect(resolveTrustedVaultRoot('/Users/example/Vault/', roots)).toBe(resolve('/Users/example/Vault'))
    expect(resolveTrustedVaultRoot('/Users/example/Vault/note/..', roots)).toBe(resolve('/Users/example/Vault'))
  })

  it('refuses a descendant of a trusted root: its backup folder would be the vault itself', () => {
    for (const path of ['/Users/example/Vault/n', '/Users/example/Vault/note/sub', '/Users/example/Vault/.git', '/Users/example/Vault/.GIT/modules/x']) {
      expect(() => resolveTrustedVaultRoot(path, roots), path).toThrow(/not trusted/u)
    }
  })

  it('refuses parents, siblings, non-strings and a trusted root with a .git segment', () => {
    for (const path of ['/Users/example', '/Users/example/Vault2', '/Users/example/Vault/../Other', 42, '', '  ']) {
      expect(() => resolveTrustedVaultRoot(path, roots), String(path)).toThrow(/not trusted/u)
    }
    expect(() => resolveTrustedVaultRoot('/Users/example/Vault/.git', ['/Users/example/Vault/.git'])).toThrow(/not trusted/u)
  })
})

describe('realpath checks with real symlinks (SEC-1)', () => {
  const cleanups: string[] = []
  afterEach(() => { for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true }) })

  function fixture() {
    const base = keptTemp.make('poutine-path-trust-')
    cleanups.push(base)
    const vault = join(base, 'Vault')
    const outside = join(base, 'Outside')
    mkdirSync(join(vault, 'note'), { recursive: true })
    mkdirSync(join(vault, '.git'), { recursive: true })
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret\n')
    writeFileSync(join(vault, '.git', 'config'), '[core]\n')
    writeFileSync(join(vault, 'note', 'a.md'), 'a\n')
    return { base, vault, outside }
  }

  it('accepts real files and links that stay inside the vault, and new files', async () => {
    const { vault } = fixture()
    symlinkSync(join(vault, 'note', 'a.md'), join(vault, 'note', 'inside-link.md'))
    expect(await resolveTrustedFilePathReal(join(vault, 'note', 'a.md'), [vault], new Set())).toBe(join(vault, 'note', 'a.md'))
    expect(await resolveTrustedFilePathReal(join(vault, 'note', 'inside-link.md'), [vault], new Set())).toBe(join(vault, 'note', 'inside-link.md'))
    expect(await resolveTrustedFilePathReal(join(vault, 'note', 'new', 'b.md'), [vault], new Set())).toBe(join(vault, 'note', 'new', 'b.md'))
  })

  it('refuses a file link or a folder link that resolves outside the vault, or into .git', async () => {
    const { vault, outside } = fixture()
    symlinkSync(join(outside, 'secret.txt'), join(vault, 'note', 'leak.md'))
    symlinkSync(outside, join(vault, 'linked-folder'))
    symlinkSync(join(vault, '.git'), join(vault, 'git-alias'))
    await expect(resolveTrustedFilePathReal(join(vault, 'note', 'leak.md'), [vault], new Set())).rejects.toThrow(/symbolic link/u)
    await expect(resolveTrustedFilePathReal(join(vault, 'linked-folder', 'secret.txt'), [vault], new Set())).rejects.toThrow(/symbolic link/u)
    // A new file under a linked folder would be created outside the vault too.
    await expect(resolveTrustedFilePathReal(join(vault, 'linked-folder', 'new.md'), [vault], new Set())).rejects.toThrow(/symbolic link/u)
    await expect(resolveTrustedFilePathReal(join(vault, 'git-alias', 'config'), [vault], new Set())).rejects.toThrow(/\.git/u)
  })

  it('refuses a link that resolves to a vault folder itself, its own or another trusted one', async () => {
    const { base, vault } = fixture()
    const other = join(base, 'OtherVault')
    mkdirSync(other)
    symlinkSync(vault, join(vault, 'note', 'self-link'))
    symlinkSync(other, join(vault, 'note', 'other-link'))
    await expect(resolveTrustedFilePathReal(join(vault, 'note', 'self-link'), [vault, other], new Set())).rejects.toThrow(/vault folder itself/u)
    await expect(resolveTrustedFilePathReal(join(vault, 'note', 'other-link'), [vault, other], new Set())).rejects.toThrow(/vault folder itself/u)
    const granted = join(base, 'granted-link')
    symlinkSync(other, granted)
    await expect(resolveTrustedFilePathReal(granted, [vault, other], new Set([granted]))).rejects.toThrow(/vault folder itself/u)
  })

  it('refuses a vault root that resolves into a .git directory', async () => {
    const { base, vault } = fixture()
    const alias = join(base, 'VaultAlias')
    symlinkSync(join(vault, '.git'), alias)
    await expect(resolveTrustedVaultRootReal(alias, [alias])).rejects.toThrow(/not trusted/u)
    expect(await resolveTrustedVaultRootReal(vault, [vault])).toBe(vault)
  })

  it('assertNotSymlink refuses a link target and allows a file or a missing one', async () => {
    const { vault, outside } = fixture()
    symlinkSync(join(outside, 'secret.txt'), join(vault, 'note', 'leak.md'))
    await expect(assertNotSymlink(join(vault, 'note', 'leak.md'))).rejects.toThrow(/symbolic link/u)
    await expect(assertNotSymlink(join(vault, 'note', 'a.md'))).resolves.toBeUndefined()
    await expect(assertNotSymlink(join(vault, 'note', 'missing.md'))).resolves.toBeUndefined()
    expect(await realpathOfNearestExisting(join(vault, 'note', 'x', 'y.md'))).toBe(join(realpathSync(vault), 'note', 'x', 'y.md'))
  })

  it('stats a regular file without reading it, and only absence is false', async () => {
    const { vault } = fixture()
    expect(readFileSync(join(vault, 'note', 'a.md'), 'utf8')).toBe('a\n')
    expect(await regularFileExistsNoFollow(join(vault, 'note', 'a.md'))).toBe(true)
    expect(readFileSync(join(vault, 'note', 'a.md'), 'utf8')).toBe('a\n')
    expect(await regularFileExistsNoFollow(join(vault, 'note', 'missing.md'))).toBe(false)
    await expect(regularFileExistsNoFollow(join(vault, 'note'))).rejects.toThrow(/not a regular file/u)
    symlinkSync(join(vault, 'note', 'a.md'), join(vault, 'note', 'inside-link.md'))
    expect(await regularFileExistsNoFollow(join(vault, 'note', 'inside-link.md'))).toBe(true)
  })

  it('reads a real file through the opened fd and refuses a directory symlink (SEC-1)', async () => {
    const { vault, outside } = fixture()
    // The walk starts at the path's own root. On Windows that is the drive (`C:\`),
    // not `\` on the current drive, which opens `D:\C:` when this process is on D:.
    // tmpdir on macOS is under /var, a root symlink the walk follows before refusing a vault link.
    const note = await openNoFollow(join(vault, 'note', 'a.md'))
    await note.close()
    await expect(readFileNoFollow(join(vault, 'note', 'a.md'))).resolves.toEqual(Buffer.from('a\n'))
    symlinkSync(outside, join(vault, 'note', 'linked-dir'))
    await expect(openNoFollow(join(vault, 'note', 'linked-dir', 'secret.txt'))).rejects.toBeInstanceOf(UntrustedPathError)
  })
})

describe('writeFileAtomicSync (real symlinks)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function vault() {
    const root = keptTemp.make('poutine-atomic-')
    dirs.push(root)
    mkdirSync(join(root, 'note'))
    return root
  }

  it('publishes a whole file at mode 0600 and leaves the previous file when the publish is refused', () => {
    const root = vault()
    const target = join(root, 'note', 'a.md')
    writeFileSync(target, 'old\n')
    expect(() => writeFileAtomicSync(target, 'new\n', {
      beforeRename: () => { throw Object.assign(new Error('killed'), { code: 'ECHAOS' }) },
    })).toThrow('killed')
    expect(readFileSync(target, 'utf8')).toBe('old\n')
    writeFileAtomicSync(target, 'new\n')
    expect(readFileSync(target, 'utf8')).toBe('new\n')
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600)
    expect(lstatSync(target).isSymbolicLink()).toBe(false)
  })

  it('refuses a symlink, including one whose target stays inside the vault, unless follow is inVault', () => {
    const root = vault()
    const outside = keptTemp.make('poutine-atomic-out-')
    dirs.push(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret\n')
    const leak = join(root, 'note', 'leak.md')
    symlinkSync(join(outside, 'secret.txt'), leak)
    expect(() => writeFileAtomicSync(leak, 'through\n')).toThrow(UntrustedPathError)
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret\n')
    expect(lstatSync(leak).isSymbolicLink()).toBe(true)

    const inside = join(root, 'note', 'real.md')
    writeFileSync(inside, 'real\n')
    const alias = join(root, 'note', 'alias.md')
    symlinkSync(inside, alias)
    expect(() => writeFileAtomicSync(alias, 'through\n')).toThrow(UntrustedPathError)
    expect(readFileSync(inside, 'utf8')).toBe('real\n')
    writeFileAtomicSync(alias, 'followed\n', { follow: 'inVault', root })
    expect(readFileSync(inside, 'utf8')).toBe('followed\n')
    expect(lstatSync(alias).isSymbolicLink()).toBe(true)
    expect(() => writeFileAtomicSync(leak, 'no\n', { follow: 'inVault', root })).toThrow(/out of the vault/u)
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret\n')
  })

  it('refuses a symlink ancestor and an exclusive publish over an existing file', () => {
    const root = vault()
    const outside = keptTemp.make('poutine-atomic-anc-')
    dirs.push(outside)
    mkdirSync(join(outside, 'note'))
    writeFileSync(join(outside, 'note', 'x.md'), 'out\n')
    symlinkSync(outside, join(root, 'linked'))
    expect(() => writeFileAtomicSync(join(root, 'linked', 'note', 'x.md'), 'in\n')).toThrow(UntrustedPathError)
    expect(readFileSync(join(outside, 'note', 'x.md'), 'utf8')).toBe('out\n')

    const target = join(root, 'note', 'a.md')
    writeFileAtomicSync(target, 'once\n', { exclusive: true })
    expect(() => writeFileAtomicSync(target, 'twice\n', { exclusive: true })).toThrow(/EEXIST|exists/u)
    expect(readFileSync(target, 'utf8')).toBe('once\n')
    unlinkSync(target)
  })
})

describe('readFileTailNoFollow (shared/contracts/runtime-debug-log)', () => {
  const temp = useTempDirs('poutine-file-tail-')

  it.each(tailCasesFile.tailCases)('$name', async ({ text, maxBytes, content, truncated }) => {
    const file = join(temp.make(), 'runtime-debug.jsonl')
    writeFileSync(file, text)
    await expect(readFileTailNoFollow(file, maxBytes)).resolves.toEqual({ content, truncated })
  })

  it('reads only the newest bytes of a file larger than the bound, and refuses a bad bound', async () => {
    const file = join(temp.make(), 'runtime-debug.jsonl')
    writeFileSync(file, `${'{"old":true}\n'.repeat(100_000)}{"n":"newest"}\n`)
    await expect(readFileTailNoFollow(file, 20)).resolves.toEqual({ content: '{"n":"newest"}\n', truncated: true })
    await expect(readFileTailNoFollow(file, -1)).rejects.toThrow(TypeError)
    await expect(readFileTailNoFollow(file, Number.NaN)).rejects.toThrow(TypeError)
  })
})
