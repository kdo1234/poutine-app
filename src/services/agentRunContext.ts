/**
 * The vault sandboxed-agent runs in this window write to (A2: their writes
 * become one commit there and they get a run-log entry). Set by
 * useSandboxAgentBridge — the window's bridge owner — and read when a run
 * starts (src/services/aiAgent.ts). Each window has its own renderer, so this
 * is per window.
 */
let vaultRoot: string | null = null

export function setSandboxAgentVaultRoot(root: string | null) {
  vaultRoot = root && root.trim() ? root : null
}

export function sandboxAgentVaultRoot(): string | null {
  return vaultRoot
}

/** Which chat started each running agent request, so its write approvals are drawn in that chat. */
const runChats = new Map<string, string>()

export function setCodingAgentRunChat(requestId: string, chatId: string) {
  runChats.set(requestId, chatId)
}

export function clearCodingAgentRunChat(requestId: string) {
  runChats.delete(requestId)
}

/** The chat that started agent request `requestId`, or '' when unknown. */
export function codingAgentRunChat(requestId: string): string {
  return runChats.get(requestId) ?? ''
}
