import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hardenedGitArgs, hardenedGitEnv, hardenedGitEnvironment, isGitCommand, replaceSymlinkWithFile, sanitizeUntrustedGitDir, writeRegularFileNoFollow } from './gitCommand'
import { poutineElectronLogger } from './logger'
import { telemetryOffEnv } from './telemetryOffEnv'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const gitBin = process.platform === 'win32' ? 'git' : '/usr/bin/git'

/** Git for Windows runs a `#!/bin/sh` hook through its shell, which does not treat `\` as a path separator. */
function shellPath(file: string): string {
  return file.replace(/\\/g, '/')
}

/** chmod 0o000 does not stop the owner reading on Windows. A deny ACE does. */
function denyConfigRead(file: string): void {
  if (process.platform !== 'win32') {
    chmodSync(file, 0o000)
    return
  }
  const user = process.env.USERNAME ?? ''
  // Generic read also blocks Node's delete. Deny only read-data so the config can still be replaced.
  execFileSync('icacls', [file, '/inheritance:r'], { stdio: 'ignore' })
  execFileSync('icacls', [file, '/grant:r', `${user}:(D,DE,DC,WDAC,AD,REA,WEA)`], { stdio: 'ignore' })
  execFileSync('icacls', [file, '/deny', `${user}:(RD)`], { stdio: 'ignore' })
}

function allowConfigRead(file: string): void {
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644)
    return
  }
  execFileSync('icacls', [file, '/remove:d', process.env.USERNAME ?? ''], { stdio: 'ignore' })
}

function git(cwd: string, args: string[], env: Record<string, string>) {
  return spawnSync(gitBin, args, { cwd, env, encoding: 'utf8' })
}

describe('hardened git invocation', () => {
  it('drops inherited GIT_* variables but keeps explicit ones and disables prompts', () => {
    const env = hardenedGitEnv({ PATH: '/usr/bin', HOME: '/h', GIT_DIR: '/evil', git_config_global: '/evil', GIT_SSH_COMMAND: 'evil' }, { GIT_ASKPASS: '/app/askpass' })
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/h', GIT_ASKPASS: '/app/askpass', ...hardenedGitEnvironment, ...telemetryOffEnv })
    // An explicit variable can't switch the hardening off.
    expect(hardenedGitEnv({}, { GIT_CONFIG_GLOBAL: '/evil', GIT_ATTR_SOURCE: 'HEAD', DO_NOT_TRACK: '0' })).toEqual({ ...hardenedGitEnvironment, ...telemetryOffEnv })
    expect(isGitCommand('git')).toBe(true)
    expect(isGitCommand('/usr/bin/git')).toBe(true)
    expect(isGitCommand('gitleaks')).toBe(false)
  })

  // The behaviour tests below can't reach every option (system config, tag signing, the
  // ssh/x509 gpg programs, a global attributes file), so the full set is pinned: removing
  // one is a reviewed SEC-1 change, not an accident.
  it('pins every hardening option and environment variable (SEC-1)', () => {
    const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'
    expect(hardenedGitArgs(['status'])).toEqual([
      '-c', 'core.fsmonitor=false',
      '-c', `core.hooksPath=${nullDevice}`,
      '-c', `core.attributesFile=${nullDevice}`,
      '-c', 'core.sshCommand=false',
      '-c', 'commit.gpgSign=false',
      '-c', 'tag.gpgSign=false',
      '-c', 'gpg.program=false',
      '-c', 'gpg.openpgp.program=false',
      '-c', 'gpg.ssh.program=false',
      '-c', 'gpg.x509.program=false',
      'status',
    ])
    expect(hardenedGitEnvironment).toEqual({
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: nullDevice,
      GIT_ATTR_NOSYSTEM: '1',
      GIT_ATTR_SOURCE: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      GIT_LITERAL_PATHSPECS: '1',
    })
  })

  it('does not run a repository hook or fsmonitor command planted in the vault', () => {
    const repo = temp.make('poutine-git-hardening-')
    tempDirs.push(repo)
    const marker = join(repo, 'pwned')
    const env = hardenedGitEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' })
    expect(git(repo, ['init', '-q'], env).status).toBe(0)
    const hook = join(repo, '.git', 'hooks', 'pre-commit')
    writeFileSync(hook, `#!/bin/sh\ntouch "${shellPath(marker)}"\n`)
    chmodSync(hook, 0o755)
    const monitor = join(repo, 'monitor.sh')
    writeFileSync(monitor, `#!/bin/sh\ntouch "${shellPath(marker)}"\n`)
    chmodSync(monitor, 0o755)
    expect(git(repo, ['config', 'core.fsmonitor', monitor], env).status).toBe(0)
    writeFileSync(join(repo, 'a.md'), 'a')
    expect(git(repo, hardenedGitArgs(['add', 'a.md']), env).status).toBe(0)
    expect(git(repo, hardenedGitArgs(['status', '--porcelain']), env).status).toBe(0)
    expect(git(repo, hardenedGitArgs(['commit', '-q', '-m', 'x']), env).status).toBe(0)
    expect(existsSync(marker)).toBe(false)
    // Control: without the hardening the planted hook does run.
    writeFileSync(join(repo, 'b.md'), 'b')
    git(repo, ['-c', 'core.fsmonitor=false', 'add', 'b.md'], env)
    git(repo, ['-c', 'core.fsmonitor=false', 'commit', '-q', '-m', 'y'], env)
    expect(existsSync(marker)).toBe(true)
  })

  function plantedRepo() {
    const repo = temp.make('poutine-git-hardening-')
    tempDirs.push(repo)
    const marker = join(repo, 'pwned')
    const payload = join(repo, 'payload.sh')
    let payloadCommand = payload
    if (process.platform === 'win32') {
      // A shebang script is not a Windows program. Git runs a filter by that command, so the control uses node.
      const script = join(repo, 'payload.cjs')
      writeFileSync(script, `const fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(marker)}, 'ran\\n'); process.stdin.pipe(process.stdout)\n`)
      payloadCommand = `"${shellPath(process.execPath)}" "${shellPath(script)}"`
    } else {
      writeFileSync(payload, `#!/bin/sh\necho "$*" >> "${shellPath(marker)}"\ncat\n`)
      chmodSync(payload, 0o755)
    }
    const env = hardenedGitEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' })
    expect(git(repo, ['init', '-q'], env).status).toBe(0)
    for (const [key, value] of [
      ['filter.x.smudge', payloadCommand], ['filter.x.clean', payloadCommand], ['diff.x.textconv', payloadCommand],
      ['commit.gpgSign', 'true'], ['gpg.program', payloadCommand], ['core.sshCommand', payloadCommand],
    ] as const) expect(git(repo, ['config', key, value], env).status).toBe(0)
    writeFileSync(join(repo, '.gitattributes'), '* filter=x diff=x\n')
    return { repo, marker, payload, env }
  }

  it('ignores a tracked .gitattributes filter or diff driver and never signs with a planted gpg program', () => {
    const { repo, marker, env } = plantedRepo()
    writeFileSync(join(repo, 'a.md'), 'a\n')
    expect(git(repo, hardenedGitArgs(['add', '-A']), env).status).toBe(0)
    expect(git(repo, hardenedGitArgs(['commit', '-q', '-m', 'x']), env).status).toBe(0)
    writeFileSync(join(repo, 'a.md'), 'b\n')
    expect(git(repo, hardenedGitArgs(['diff', 'HEAD']), env).status).toBe(0)
    rmSync(join(repo, 'a.md'))
    expect(git(repo, hardenedGitArgs(['checkout', 'HEAD', '--', '.']), env).status).toBe(0)
    expect(readFileSync(join(repo, 'a.md'), 'utf8')).toBe('a\n')
    expect(existsSync(marker)).toBe(false)
    // Control: unhardened, the planted filter runs.
    rmSync(join(repo, 'a.md'))
    git(repo, ['checkout', 'HEAD', '--', '.'], { PATH: process.env.PATH ?? '/usr/bin', HOME: repo, GIT_CONFIG_NOSYSTEM: '1' })
    expect(existsSync(marker)).toBe(true)
  })

  it('treats pathspecs literally', () => {
    const { repo, env } = plantedRepo()
    rmSync(join(repo, '.gitattributes'))
    writeFileSync(join(repo, 'a.md'), 'a\n')
    writeFileSync(join(repo, 'b.md'), 'b\n')
    expect(git(repo, hardenedGitArgs(['add', '--', ':(glob)*.md']), env).status).not.toBe(0)
    expect(git(repo, hardenedGitArgs(['add', '--', '*.md']), env).status).not.toBe(0)
    expect(git(repo, hardenedGitArgs(['status', '--porcelain']), env).stdout).not.toMatch(/^A /mu)
  })

  it('sanitizes an untrusted .git: minimal config, no hooks, attributes, alternates or commondir', async () => {
    const { repo, payload } = plantedRepo()
    const gitDir = join(repo, '.git')
    mkdirSync(join(gitDir, 'info'), { recursive: true })
    writeFileSync(join(gitDir, 'info', 'attributes'), '* filter=x\n')
    mkdirSync(join(gitDir, 'objects', 'info'), { recursive: true })
    writeFileSync(join(gitDir, 'objects', 'info', 'alternates'), '/elsewhere/objects\n')
    writeFileSync(join(gitDir, 'commondir'), '/elsewhere\n')
    await sanitizeUntrustedGitDir(gitDir)
    const config = readFileSync(join(gitDir, 'config'), 'utf8')
    expect(config).not.toContain(payload)
    expect(config).toMatch(/^\[core\]$/mu)
    // R13: core.filemode is probed as `git init` does; a temporary folder on the Mac keeps the executable bit.
    // Windows temp volumes do not, so the same probe records filemode false.
    expect(config).toMatch(process.platform === 'win32' ? /^\tfilemode = false$/mu : /^\tfilemode = true$/mu)
    expect(readdirSync(gitDir).filter((name) => name.startsWith('config.filemode-probe'))).toEqual([])
    for (const entry of ['hooks', 'info/attributes', 'commondir', 'objects/info/alternates']) expect(existsSync(join(gitDir, entry)), entry).toBe(false)
    const env = hardenedGitEnv(process.env)
    expect(git(repo, ['config', '--list', '--local'], env).stdout).not.toMatch(/filter|gpg|sshcommand/iu)
    // Probed like `git init` (WN5): this volume keeps file modes, and the probe file is gone.
    expect(git(repo, ['config', '--get', 'core.filemode'], env).stdout.trim()).toBe(process.platform === 'win32' ? 'false' : 'true')
    expect(readdirSync(gitDir).filter((name) => name.startsWith('.ptmp-'))).toEqual([])
  })

  it('writes core.filemode = false when the probe finds a volume without file modes', async () => {
    const { repo } = plantedRepo()
    const gitDir = join(repo, '.git')
    await sanitizeUntrustedGitDir(gitDir, () => false)
    expect(readFileSync(join(gitDir, 'config'), 'utf8')).toMatch(/^\tfilemode = false$/mu)
  })

  it('logs an unreadable git config and still replaces it; a missing config does not log', async () => {
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      const missing = plantedRepo()
      rmSync(join(missing.repo, '.git', 'config'))
      await sanitizeUntrustedGitDir(join(missing.repo, '.git'))
      expect(logged.mock.calls.map((call) => call[0])).not.toContain('backup.git_config_unreadable')
      const blocked = plantedRepo()
      const configPath = join(blocked.repo, '.git', 'config')
      denyConfigRead(configPath)
      try {
        await sanitizeUntrustedGitDir(join(blocked.repo, '.git'))
      } finally {
        if (existsSync(configPath)) allowConfigRead(configPath)
      }
      expect(readFileSync(configPath, 'utf8')).toMatch(/repositoryformatversion = 0/u)
      expect(logged.mock.calls.map((call) => call[0])).toContain('backup.git_config_unreadable')
    } finally {
      logged.mockRestore()
    }
  })

  it('writes core.filemode = false for a volume that does not keep file modes, so exFAT and SMB vaults are not all modified (WN5)', async () => {
    const { repo } = plantedRepo()
    // The node project shares loaded modules across files (isolate: false), so the probe is mocked on a fresh
    // module graph here and undone after, whatever file loaded gitCommand first.
    vi.resetModules()
    vi.doMock(import('./atomicWrite'), async (importOriginal) => ({ ...(await importOriginal()), directoryKeepsFileModes: () => false }))
    try {
      const fresh = await import('./gitCommand')
      await fresh.sanitizeUntrustedGitDir(join(repo, '.git'))
    } finally {
      vi.doUnmock('./atomicWrite')
      vi.resetModules()
    }
    expect(git(repo, ['config', '--get', 'core.filemode'], hardenedGitEnv(process.env)).stdout.trim()).toBe('false')
  })

  it('refuses to sanitize a .git that is a symlink', async () => {
    const dir = temp.make('poutine-git-hardening-')
    tempDirs.push(dir)
    mkdirSync(join(dir, 'real'))
    symlinkSync(join(dir, 'real'), join(dir, '.git'))
    await expect(sanitizeUntrustedGitDir(join(dir, '.git'))).rejects.toThrow(/not a directory/u)
    expect(existsSync(join(dir, 'real', 'config'))).toBe(false)
  })

  it('refuses a .git entry reached through a directory symlink and does not delete the outside file', async () => {
    const dir = temp.make('poutine-git-hardening-')
    tempDirs.push(dir)
    const gitDir = join(dir, '.git')
    mkdirSync(gitDir)
    const outside = join(dir, 'outside')
    mkdirSync(outside)
    const attributes = join(outside, 'attributes')
    writeFileSync(attributes, '* filter=x\n')
    symlinkSync(outside, join(gitDir, 'info'))
    await expect(sanitizeUntrustedGitDir(gitDir)).rejects.toThrow(/not a directory/u)
    expect(existsSync(attributes)).toBe(true)
    expect(readFileSync(attributes, 'utf8')).toBe('* filter=x\n')
    expect(lstatSync(join(gitDir, 'info')).isSymbolicLink()).toBe(true)
  })

  it('replaces a symlink with a regular file and does not write its target', async () => {
    const dir = temp.make('poutine-git-hardening-')
    tempDirs.push(dir)
    const target = join(dir, 'outside')
    writeFileSync(target, 'secret')
    const link = join(dir, '.gitignore')
    symlinkSync(target, link)
    await expect(replaceSymlinkWithFile(link, 'canonical\n')).resolves.toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('secret')
    expect(lstatSync(link).isSymbolicLink()).toBe(false)
    expect(readFileSync(link, 'utf8')).toBe('canonical\n')
    const regular = join(dir, 'regular')
    writeFileSync(regular, 'keep')
    await expect(replaceSymlinkWithFile(regular, 'new')).resolves.toBe(false)
    expect(readFileSync(regular, 'utf8')).toBe('keep')
    await expect(replaceSymlinkWithFile(join(dir, 'missing'), 'x')).resolves.toBe(false)
    expect(existsSync(join(dir, 'missing'))).toBe(false)
  })

  it('does not follow a symlink when writing a regular file', async () => {
    const dir = temp.make('poutine-git-hardening-')
    tempDirs.push(dir)
    const target = join(dir, 'outside')
    writeFileSync(target, 'secret')
    const link = join(dir, '.gitignore')
    symlinkSync(target, link)
    await expect(writeRegularFileNoFollow(link, 'canonical\n')).rejects.toThrow(/symbolic link/u)
    expect(readFileSync(target, 'utf8')).toBe('secret')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    const regular = join(dir, 'regular')
    await writeRegularFileNoFollow(regular, 'canonical\n')
    expect(readFileSync(regular, 'utf8')).toBe('canonical\n')
    expect(lstatSync(regular).isSymbolicLink()).toBe(false)
  })
})
