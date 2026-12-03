import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const electronMainSource = readFileSync(resolve(root, 'electron/main.ts'), 'utf8')
const appIpcSource = readFileSync(resolve(root, 'electron/appIpc.ts'), 'utf8')
const vaultIpcSource = readFileSync(resolve(root, 'electron/vaultIpc.ts'), 'utf8')
const windowSessionStoreSource = readFileSync(resolve(root, 'electron/windowSessionStore.ts'), 'utf8')

function vaultHandler(channel: string): string {
  const start = vaultIpcSource.indexOf(`ipc.handle('${channel}'`)
  const end = vaultIpcSource.indexOf('\n  })\n', start)
  return vaultIpcSource.slice(start, end === -1 ? undefined : end)
}

describe('workspace git flush source contract', () => {
  it('returns git autocommit failures from explicit vault flushes', () => {
    expect(electronMainSource).toMatch(/type WorkspaceGitFlushResult = \{ ok: true; committed\?: boolean; deferred\?: boolean; keepPending\?: string\[\] \} \| \{ ok: false; reason: string \}/)
    expect(electronMainSource).toMatch(/async function commitWorkspaceFiles\(root: string, paths: string\[\]\): Promise<WorkspaceGitFlushResult>/)
    expect(electronMainSource).toMatch(/return workspaceGitFlushFailure\(staged\.stderr \|\| \(staged\.step === 'stage' \? 'Unable to stage workspace files for git autocommit\.' : 'Unable to commit workspace files\.'\)\)/)
    expect(electronMainSource).toMatch(/async function flushWorkspaceGitCommit\(root: string\): Promise<WorkspaceGitFlushResult>/)
    expect(vaultIpcSource).toMatch(/const flushed = await deps\.flushWorkspaceGitCommit\(trustedRoot\)\n {4}if \(!flushed\.ok\) throw new Error\(flushed\.reason\)/)
  })

  it('runs both autocommits under the repo write lock with abandoned-git-lock recovery (SYNC-3, SYNC-4)', () => {
    for (const name of ['commitWorkspaceFiles', 'commitWorkspaceSnapshot']) {
      const start = electronMainSource.indexOf(`async function ${name}(`)
      expect(start, name).toBeGreaterThan(-1)
      const body = electronMainSource.slice(start, electronMainSource.indexOf('\n}\n', start))
      expect(body, name).toMatch(/withRecoveredRepoWriteLock\(root, async \(\)(: Promise<WorkspaceGitFlushResult>)? => \{/)
    }
  })

  it('refuses a missing vault folder, then recovers an interrupted .git swap, then creates the repo under the lock, before any other git call of a vault it opens (SE2, SYNC-3, SYNC-4)', () => {
    const body = vaultHandler('vault:watch')
    const claim = body.indexOf('deps.claimVaultInstanceLock(trustedRoot)')
    const recover = body.indexOf('await deps.gitRepoBackupStore.recoverInterruptedRestore(trustedRoot)')
    const ensure = body.indexOf('await deps.ensureWorkspaceGitRepo(trustedRoot)')
    // A vault folder that is gone or can't be opened is refused, with its typed reason, before the window may use it or anything touches it (SE2, SE3).
    const refuseMissing = body.indexOf("if (availability === 'missing') return { ok: false, reason: 'missing' }")
    expect(refuseMissing).toBeGreaterThan(-1)
    expect(body.indexOf("if (availability === 'permission') return { ok: false, reason: 'permission' }")).toBeGreaterThan(refuseMissing)
    expect(body.indexOf("if (availability === 'io') return { ok: false, reason: 'io' }")).toBeGreaterThan(refuseMissing)
    expect(body.indexOf('windowVaultAccess.mount(')).toBeGreaterThan(refuseMissing)
    const ensureLocked = electronMainSource.slice(electronMainSource.indexOf('async function ensureWorkspaceGitRepoLocked('))
    const ensureLockedBody = ensureLocked.slice(0, ensureLocked.indexOf('\n}\n'))
    expect(ensureLockedBody).toMatch(/if \(vaultFolderMissing\(root\)\) throw vaultFolderMissingError\(root\)/)
    expect(ensureLockedBody).not.toMatch(/mkdir/)
    expect(claim).toBeGreaterThan(refuseMissing)
    expect(recover).toBeGreaterThan(claim)
    expect(ensure).toBeGreaterThan(recover)
    expect(electronMainSource).toMatch(/function ensureWorkspaceGitRepo\(root: string\) \{\n {2}return withRecoveredRepoWriteLock\(root, \(\) => ensureWorkspaceGitRepoLocked\(root\)\)/)
    // Not raced against the first vault's git init at startup.
    expect(electronMainSource).not.toMatch(/void gitRepoBackupStore\.recoverInterruptedRestore\(/)
  })

  it('does not rewrite vault files when a vault opens or when chat files are listed', () => {
    expect(electronMainSource).not.toMatch(/migrateLegacyVault|legacyVaultMigration|hasLegacyVaultForms/)
    const watch = vaultHandler('vault:watch')
    expect(watch.slice(0, watch.indexOf('vaultMounts.mount('))).not.toMatch(/migrateLegacy/)
    expect(vaultHandler('vault:listChatFiles')).not.toMatch(/migrateLegacy/)
  })

  it('commits through the vault write queue only: auto commits log their failures and arm the remote push (STORE-9)', () => {
    // Main's own vault write chain is gone: every vault write and commit is a job of the queue.
    expect(electronMainSource).not.toMatch(/queueVaultOperation\(|gitStateFor\(|scheduleWorkspaceGitCommit\(/)
    for (const channel of ['vault:writeFile', 'vault:writeFileIfUnchanged', 'vault:queueTextWrite']) {
      expect(vaultHandler(channel), channel).toMatch(/queueTrustedVaultTextWrite\(event\.sender\.id,/)
    }
    for (const channel of ['vault:appendFile', 'vault:writeBinaryFile', 'vault:deleteFile', 'vault:moveFile']) {
      expect(vaultHandler(channel), channel).toMatch(/vaultWriteQueueFor\(root\)\.\w+\([\s\S]*event\.sender\.id[,)]/)
    }
    // A commit's outcome has a typed consumer (SD3): a failure is logged and every window of the
    // vault hears the commit health (the notice with Retry); its paths stay pending.
    expect(electronMainSource).toMatch(/onCommitHealth: \(health, failure\) => \{\s*if \(failure\) poutineElectronLogger\.warn\('workspace_git\.flush_failed'[^\n]*\n\s*sendToVaultWindows\(root, 'app:notice', commitHealthNoticeEvent\(root, health\)\)/)
    expect(electronMainSource).not.toMatch(/onBackgroundError/)
    // A commit arms the debounced push to the configured git remote.
    expect(electronMainSource).toMatch(/if \(result\.committed\) \{[\s\S]*?scheduleRemoteSyncPush\(root\)/)
    // A merge in progress, or a pending-merge list that cannot be read, defers. It does
    // not report a clean skip, which would drop the paths (STORE-9, SYNC-1, READ-2).
    for (const name of ['commitWorkspaceFiles', 'commitWorkspaceSnapshot']) {
      const start = electronMainSource.indexOf(`async function ${name}(`)
      const body = electronMainSource.slice(start, electronMainSource.indexOf('\n}\n', start))
      expect(body, name).toMatch(/mergeHead\.code === 0\) return \{ ok: true, committed: false, deferred: true \}/)
      expect(body, name).toMatch(/'defer' in heldOrDefer\) return \{ ok: true, committed: false, deferred: true \}/)
    }
    // SY4: the snapshot takes every tracked path (no extension or dot-segment filter).
    expect(electronMainSource).toMatch(/dirtyCommittablePathsFromStatusZ\(status\.stdout\)/)
    expect(electronMainSource).not.toMatch(/snapshotsPath/)
    expect(electronMainSource).toMatch(/result\.deferred \? \{ deferred: true \}/)
    expect(vaultIpcSource).toMatch(/windowVaultAccess\.stillHolds\(trustedRoot, event\.sender\.id\)\) return \{ ok: true \}/)
  })

  it('bounds lifecycle git flushes so app close, quit, and restart cannot hang forever', () => {
    expect(electronMainSource).toMatch(/const workspaceGitLifecycleFlushTimeoutMs = 2_500/)
    expect(electronMainSource).toMatch(/async function flushAllWorkspaceGitCommitsBounded\(reason: string, timeoutMs = workspaceGitLifecycleFlushTimeoutMs\)/)
    expect(electronMainSource).toMatch(/poutineElectronLogger\.info\('workspace_git\.lifecycle_flush_start', \{ reasonCode: reason, timeoutMs, roots \}\)/)
    expect(electronMainSource).toMatch(/poutineElectronLogger\.warn\('workspace_git\.lifecycle_flush_timeout', \{ reasonCode: reason, timeoutMs \}\)/)
    expect(electronMainSource).toMatch(/poutineElectronLogger\.info\('workspace_git\.lifecycle_flush_complete'/)
    expect(electronMainSource).toMatch(/await flushAllWorkspaceGitCommitsBounded\('restart'\)/)
    expect(electronMainSource).toMatch(/const flushed = await flushRendererUnsavedData\(win, 'window-close'\)\n(?:\s*\/\/.*\n)*\s*closing = await windowMayCloseAfterFlush\(flushed, [^\n]*\n\s*if \(closing\) await flushAllWorkspaceGitCommitsBounded\('window-close'\)/)
    expect(electronMainSource).toMatch(/if \(!closing\) \{[^\n]*\}\n\s*else if \(action === 'hide' && !appIsQuitting && !win\.isDestroyed\(\)\) win\.hide\(\)\n\s*else if \(!win\.isDestroyed\(\)\) win\.destroy\(\)/)
    expect(electronMainSource).toMatch(/run: async \(\) => \{ const flushed = await flushAllRendererUnsavedData\('before-quit'\); rendererFlushFailed = flushed\.refused; return flushed \} \},\n(?:\s*\/\/.*\n)*\s*\{ name: 'confirm-unsaved-quit', unbounded: true, run: [^\n]*\n(?:\s*\/\/.*\n)*\s*\{ name: 'lan-sync-helper-stop', run: \(\) => \{ killLanSyncHelper\(\); return Promise\.resolve\(\) \} },\n(?:\s*\/\/.*\n)*\s*\{ name: 'sandbox-agent-runs', run: \(\) => sandboxAgentHost\.quitRuns\(\) \},\n(?:\s*\/\/.*\n)*\s*\{ name: 'vault-writes', unbounded: true, run: [^\n]*\.idle\(\)\)\) \},\n(?:\s*\/\/.*\n)*\s*\{ name: 'agent-run-handoff', unbounded: true, run: \(\) => agentRunServices\.handOffRunsOnQuit\(\) \},\n\s*\{ name: 'workspace-git-flush', run: \(\) => flushAllWorkspaceGitCommitsBounded\('before-quit'\) \}/)
    expect(electronMainSource).not.toMatch(/await flushAllWorkspaceGitCommits\(\)/)
    const shutdownAt = electronMainSource.indexOf('const appShutdown = createAppShutdown(')
    // M2: a quit Keep open cancels leaves the LAN helper running, so it stops in a step past the question, never in before-quit.
    const beforeQuit = electronMainSource.slice(electronMainSource.indexOf("app.on('before-quit'"), electronMainSource.indexOf("app.on('quit'"))
    expect(beforeQuit).not.toMatch(/killLanSyncHelper\(\)/)
    expect(electronMainSource.slice(shutdownAt)).toMatch(/name: 'confirm-unsaved-quit'[^\n]*\n(?:\s*\/\/.*\n)*\s*\{ name: 'lan-sync-helper-stop', run: \(\) => \{ killLanSyncHelper\(\); return Promise\.resolve\(\) \} },/)
    // A cancelled quit tells every window to release its quit lock; the dialog buttons say what they do.
    expect(electronMainSource.slice(shutdownAt)).toMatch(/cancelled: \(\) => \{[^}]*for \(const win of BrowserWindow\.getAllWindows\(\)\) if \(!win\.isDestroyed\(\)\) sendIpcEvent\(win\.webContents, 'app:quit-cancelled'\)/)
    expect(electronMainSource).toMatch(/cancelLabel: contents \? 'Keep Window Open' : 'Keep Open'/)
    expect(electronMainSource).toMatch(/buttons: \[question\.confirmLabel, question\.cancelLabel \?\? 'Cancel'\]/)
    const quit = electronMainSource.slice(shutdownAt, electronMainSource.indexOf("app.on('before-quit'", shutdownAt))
    expect(quit).toMatch(/killLanSyncHelper\(\)\s*codingAgentRuns\.killAll\(\)\s*sandboxAgentHost\.abortAll\(sandboxAgentAppQuitReason\)\s*learnKernelHost\.stopAll\(\)\s*speechHelperHost\?\.shutdown\(\)\s*if \(canUseManagedDevRestart\(\)\)/)
    // The handoff is the step above, under the repo write lock; nothing writes the hold unlocked.
    expect(electronMainSource.match(/handOffRunsOnQuit\(/g)).toHaveLength(1)
    const stopProcesses = electronMainSource.slice(electronMainSource.indexOf('stopProcesses: (id) => {'))
    expect(stopProcesses.slice(0, stopProcesses.indexOf("else if (id === 'mlx-lm')"))).toMatch(/if \(id === 'python-runtime'\) \{\s*sandboxAgentHost\.abortAll\(sandboxAgentRuntimeRemovedReason\)/)
    expect(quit.match(/killEveryRecordedCodexProcess\(\)\s*app\.exit\(0\)/g)).toHaveLength(1)
    const open = vaultHandler('vault:watch')
    expect(open).toMatch(/let restoreRecovered = true/)
    expect(open).toMatch(/if \(restoreRecovered\) \{\s*void queue\.snapshot\(\)/)
  })

  it('exports a diagnostic bundle only after both flushes succeed', () => {
    const start = appIpcSource.indexOf("ipc.handle('app:exportDiagnosticBundle'")
    const body = appIpcSource.slice(start, appIpcSource.indexOf('\n  })\n', start))
    const flushAt = body.indexOf('requireVaultFlush(')
    const writeAt = body.indexOf('deps.saveDiagnosticBundle(')
    expect(flushAt).toBeGreaterThan(0)
    expect(writeAt).toBeGreaterThan(flushAt)
    const wrapperAt = electronMainSource.indexOf('function saveDiagnosticBundle')
    const wrapper = electronMainSource.slice(wrapperAt, electronMainSource.indexOf('\n}\n', wrapperAt))
    expect(wrapper).toContain('writeFileAtomic(diagnosticExportPath')
  })

  it('uses a fresh session-state read before synchronous window-state persistence', () => {
    expect(windowSessionStoreSource).toMatch(/function patchWindowBoundsSync\(sessionIdInput: string, bounds: WindowBounds\) \{\s*const sessionId = stringValue\(sessionIdInput\)\.trim\(\)\s*if \(!sessionId\) return\s*const current = deps\.readSettingsSync\(\)/)
  })
})
