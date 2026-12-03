/**
 * Windows remote sync (SYNC-9). Spawns `PoutineGitRemote`, which links
 * PoutineGitCore and runs `RemoteRelaySyncService`: fetch, `SyncCoordinator.apply
 * passiveBundle`, a push that is not a force push, and erase. Electron answers
 * the merge calls. The token travels on stdin, never in argv.
 */
import { WindowsRemoteGitError, windowsRemoteGit } from './remoteGit'
import { runGitRemoteProcess, type GitRemoteCommand, type GitRemoteResult } from './remoteGitSession'

export type WindowsRemoteSyncCommand = GitRemoteCommand

export type WindowsRemoteSyncResult = GitRemoteResult

export async function runWindowsRemoteSyncRound(input: {
  command: WindowsRemoteSyncCommand
  repoPath: string
  remoteUrl: string
  remoteToken?: string
  remoteUsername?: string
  deviceId?: string
  deviceName?: string
  objectPath?: string
  previewOnly?: boolean
  roots?: readonly string[]
  file?: string
  args?: string[]
  answer?: Parameters<typeof runGitRemoteProcess>[0]['answer']
  launch?: Parameters<typeof runGitRemoteProcess>[0]['launch']
}): Promise<WindowsRemoteSyncResult> {
  const remoteUrl = input.remoteUrl.trim()
  if (!remoteUrl) return { status: 'error', errorCode: 'not_configured', message: 'No remote is configured.' }
  if (input.remoteToken && /[\r\n]/u.test(input.remoteToken)) {
    return { status: 'error', errorCode: 'sync_failed', message: 'The remote token contains a line break, so it was not sent.' }
  }
  const deviceId = input.deviceId?.trim() ?? ''
  if (!deviceId) return { status: 'error', errorCode: 'sync_failed', message: 'This device has no id yet, so Remote Sync stopped.' }
  const file = input.file ?? windowsRemoteGit.executablePath(undefined, input.roots)
  if (!file) {
    return { status: 'error', errorCode: 'sync_failed', message: new WindowsRemoteGitError().message }
  }
  return runGitRemoteProcess({
    file,
    ...(input.args ? { args: input.args } : {}),
    ...(input.answer ? { answer: input.answer } : {}),
    ...(input.launch ? { launch: input.launch } : {}),
    request: {
      command: input.command,
      repoPath: input.repoPath,
      remoteUrl,
      deviceId,
      ...(input.remoteToken ? { remoteToken: input.remoteToken } : {}),
      ...(input.remoteUsername ? { remoteUsername: input.remoteUsername } : {}),
      ...(input.deviceName ? { deviceName: input.deviceName } : {}),
      ...(input.objectPath ? { objectPath: input.objectPath } : {}),
      ...(input.previewOnly ? { previewOnly: true } : {}),
    },
  })
}
