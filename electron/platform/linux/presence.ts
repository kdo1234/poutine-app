import type { WindowsPresence, WindowsPresenceResult } from '../win32/presence'

const notPermitted = /access is denied|not permitted|requires elevation|authorization required|polkit/iu

export type LinuxPresenceCommand = (
  command: string,
  args: string[],
  options?: { allowFailure?: boolean },
) => Promise<{ code: number; stdout: string; stderr: string }>

type LinuxPresenceMethod = 'fprintd' | 'polkit'

export type LinuxPresenceResult =
  | { success: true; method: LinuxPresenceMethod }
  | { success: false; reason: 'not-authenticated'; method: LinuxPresenceMethod }

/** True only when fprintd lists a reader. A refusal or "no devices" is not a reader. */
export function linuxFingerprintReaderFromList(result: { code: number; stdout: string; stderr: string }): boolean {
  if (result.code !== 0) return false
  const text = `${result.stdout}\n${result.stderr}`
  if (notPermitted.test(text)) return false
  if (/no devices/iu.test(text)) return false
  return text.trim().length > 0
}

export type LinuxPresencePrompts = {
  fingerprint: (prompt: string) => Promise<boolean>
  polkit: (prompt: string) => Promise<boolean>
}

/**
 * fprintd when a reader exists; otherwise polkit on every machine.
 * A fingerprint cancel is not turned into a polkit prompt.
 */
export async function linuxUserPresence(
  readerExists: boolean,
  prompts: LinuxPresencePrompts,
  prompt: string,
): Promise<LinuxPresenceResult> {
  if (readerExists) {
    const ok = await prompts.fingerprint(prompt)
    return ok ? { success: true, method: 'fprintd' } : { success: false, reason: 'not-authenticated', method: 'fprintd' }
  }
  const ok = await prompts.polkit(prompt)
  return ok ? { success: true, method: 'polkit' } : { success: false, reason: 'not-authenticated', method: 'polkit' }
}

function ipcResult(result: LinuxPresenceResult): WindowsPresenceResult {
  const method = result.method === 'fprintd' ? 'hello' as const : 'password' as const
  return result.success
    ? { success: true, method }
    : { success: false, reason: 'not-authenticated', method }
}

export function createLinuxPresence(deps: {
  runCommand: LinuxPresenceCommand
  promptFingerprint?: (prompt: string) => Promise<boolean>
  promptPolkit?: (prompt: string) => Promise<boolean>
}): WindowsPresence {
  // fprintd-verify's only argument is a username. The presence prompt is not one.
  // Omitting it verifies the current user.
  const fingerprint = deps.promptFingerprint ?? (() => runPrompt(deps.runCommand, 'fprintd-verify', []))
  const polkit = deps.promptPolkit ?? (() => runPrompt(deps.runCommand, 'pkexec', ['/usr/bin/true']))
  return {
    async credentialExists() {
      try {
        const user = process.env.USER || process.env.LOGNAME || ''
        const result = await deps.runCommand('fprintd-list', user ? [user] : [], { allowFailure: true })
        return linuxFingerprintReaderFromList(result)
      } catch {
        // best-effort: a fingerprint list that cannot run means no reader
        return false
      }
    },
    async authenticate(prompt) {
      const exists = await this.credentialExists()
      return ipcResult(await linuxUserPresence(exists, { fingerprint, polkit }, prompt))
    },
  }
}

async function runPrompt(runCommand: LinuxPresenceCommand, command: string, args: string[]): Promise<boolean> {
  try {
    const result = await runCommand(command, args, { allowFailure: true })
    return result.code === 0 && !notPermitted.test(`${result.stdout}\n${result.stderr}`)
  } catch {
    // best-effort: a prompt the desktop cannot start is a refusal
    return false
  }
}
