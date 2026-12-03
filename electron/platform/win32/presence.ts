import { createRequire } from 'node:module'

/** Per-user Windows Hello container. `reg query` on this key is read-only and does not elevate. */
export const windowsHelloCredentialKey = 'HKCU\\Software\\Microsoft\\Ngc'

const notPermitted = /access is denied|not permitted|requires elevation|elevation required/iu
const credentialLine = /^HKEY_CURRENT_USER\\Software\\Microsoft\\Ngc\\[^\\\s]+/imu

/** Current-user credential dialog (Windows Hello when one is enrolled). Not a generic password box. */
const windowsHelloPromptFlags = 0x200
/** Generic credential dialog: a password prompt, not Windows Hello. */
const windowsPasswordPromptFlags = 0x1

export type WindowsPresenceCommand = (
  command: string,
  args: string[],
  options?: { allowFailure?: boolean },
) => Promise<{ code: number; stdout: string; stderr: string }>

export type WindowsPresenceMethod = 'hello' | 'password'

export type WindowsPresenceResult =
  | { success: true; method: WindowsPresenceMethod }
  | { success: false; reason: 'not-authenticated'; method: WindowsPresenceMethod }

/** True only when the read-only query lists a Hello credential. A refusal is not a credential. */
export function windowsHelloCredentialFromQuery(result: { code: number; stdout: string; stderr: string }): boolean {
  if (result.code !== 0) return false
  if (notPermitted.test(`${result.stdout}\n${result.stderr}`)) return false
  return credentialLine.test(result.stdout)
}

export function windowsCredentialPromptFlags(method: WindowsPresenceMethod): number {
  return method === 'hello' ? windowsHelloPromptFlags : windowsPasswordPromptFlags
}

export type WindowsPresencePrompts = {
  hello: (prompt: string) => Promise<boolean>
  password: (prompt: string) => Promise<boolean>
}

/**
 * Windows Hello when a credential exists; otherwise a password prompt.
 * This does not call LocalAuthentication or `promptTouchID`.
 * A Hello cancel is not turned into a password prompt.
 */
export async function windowsUserPresence(
  credentialExists: boolean,
  prompts: WindowsPresencePrompts,
  prompt: string,
): Promise<WindowsPresenceResult> {
  if (credentialExists) {
    const ok = await prompts.hello(prompt)
    return ok ? { success: true, method: 'hello' } : { success: false, reason: 'not-authenticated', method: 'hello' }
  }
  const ok = await prompts.password(prompt)
  return ok ? { success: true, method: 'password' } : { success: false, reason: 'not-authenticated', method: 'password' }
}

export type WindowsPresence = {
  credentialExists: () => Promise<boolean>
  authenticate: (prompt: string) => Promise<WindowsPresenceResult>
}

export function createWindowsPresence(deps: {
  runCommand: WindowsPresenceCommand
  promptHello?: (prompt: string) => Promise<boolean>
  promptPassword?: (prompt: string) => Promise<boolean>
}): WindowsPresence {
  const hello = deps.promptHello ?? ((prompt: string) => promptWindowsCredential('hello', prompt))
  const password = deps.promptPassword ?? ((prompt: string) => promptWindowsCredential('password', prompt))
  const presence: WindowsPresence = {
    async credentialExists() {
      try {
        const result = await deps.runCommand('reg', ['query', windowsHelloCredentialKey], { allowFailure: true })
        return windowsHelloCredentialFromQuery(result)
      } catch {
        // best-effort: a query that cannot run is not a Hello credential
        return false
      }
    },
    async authenticate(prompt) {
      const exists = await presence.credentialExists()
      return windowsUserPresence(exists, { hello, password }, prompt)
    },
  }
  return presence
}

type KoffiFunc = {
  (...args: unknown[]): unknown
  async: (...args: unknown[]) => Promise<number>
}

type KoffiModule = {
  load: (file: string) => { func: (signature: string) => KoffiFunc }
  struct: (name: string, fields: Record<string, string>) => unknown
  sizeof: (type: unknown) => number
}

let credUiPrompt: ((method: WindowsPresenceMethod, prompt: string) => Promise<boolean>) | null | undefined

/**
 * The system credential dialog. The output buffer is the password; it is freed and never read.
 * A missing library or a refused dialog is not authenticated.
 */
async function promptWindowsCredential(method: WindowsPresenceMethod, prompt: string): Promise<boolean> {
  try {
    const call = loadCredUiPrompt()
    if (!call) return false
    return await call(method, prompt)
  } catch {
    // best-effort: a credential dialog that cannot be shown is not authenticated
    return false
  }
}

function loadCredUiPrompt(): ((method: WindowsPresenceMethod, prompt: string) => Promise<boolean>) | null {
  if (credUiPrompt !== undefined) return credUiPrompt
  credUiPrompt = null
  try {
    const koffi = createRequire(import.meta.url)('koffi') as KoffiModule
    const credui = koffi.load('credui.dll')
    const ole32 = koffi.load('ole32.dll')
    const infoType = koffi.struct('CREDUI_INFOW', {
      cbSize: 'uint32_t',
      hwndParent: 'void *',
      pszMessageText: 'str16',
      pszCaptionText: 'str16',
      hbmBanner: 'void *',
    })
    const promptFor = credui.func('uint32_t __stdcall CredUIPromptForWindowsCredentialsW(_In_ CREDUI_INFOW *pUiInfo, uint32_t dwAuthError, _Inout_ uint32_t *pulAuthPackage, _In_ void *pvInAuthBuffer, uint32_t ulInAuthBufferSize, _Out_ void **ppvOutAuthBuffer, _Out_ uint32_t *pulOutAuthBufferSize, _Inout_ int *pfSave, uint32_t dwFlags)')
    const freeBuffer = ole32.func('void __stdcall CoTaskMemFree(void *pv)')
    credUiPrompt = async (method, text) => {
      const outBuffer: unknown[] = [null]
      try {
        const code = await promptFor.async(
          {
            cbSize: koffi.sizeof(infoType),
            hwndParent: null,
            pszMessageText: text,
            pszCaptionText: 'Unlock Poutine',
            hbmBanner: null,
          },
          0,
          [0],
          null,
          0,
          outBuffer,
          [0],
          [0],
          windowsCredentialPromptFlags(method),
        )
        return code === 0
      } finally {
        const secret = outBuffer[0]
        if (secret != null) {
          try {
            freeBuffer(secret)
          } catch {
            // best-effort: the credential buffer is still not read
          }
        }
      }
    }
  } catch {
    credUiPrompt = null
  }
  return credUiPrompt
}
