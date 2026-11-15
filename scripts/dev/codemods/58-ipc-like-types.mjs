#!/usr/bin/env node
/**
 * Item 58 (X#8): each register*Ipc module's local `IpcLike` type (`handle(channel: string, ...)`)
 * becomes a Pick of the channel-table-keyed TrustedIpcMain (electron/trustedIpc.ts), keeping the
 * module's own event type, so a module handler gets its arguments' types from
 * src/platform/ipcChannels.ts and a channel the table lacks does not type-check.
 *
 *   node scripts/dev/codemods/58-ipc-like-types.mjs           # dry run
 *   node scripts/dev/codemods/58-ipc-like-types.mjs --write
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const write = process.argv.includes('--write')
const files = [
  'electron/sandboxAgentHost.ts', 'electron/peopleDirectoryIpc.ts', 'electron/runMcpServerCredentials.ts', 'electron/lanBackgroundSync.ts',
  'electron/appleFoundationModelsClient.ts', 'electron/learnKernelHost.ts', 'electron/transcriptionRetryIpc.ts', 'electron/listeningKeepAwake.ts',
  'electron/secretIpc.ts', 'electron/providerRelay.ts', 'electron/devInvariants.ts', 'electron/speechHelperIpc.ts', 'electron/trackerRelay.ts',
  'electron/permissionSettingsIpc.ts', 'electron/agentRunServices.ts', 'electron/components/componentsIpc.ts',
]
// `type IpcLike = { ... }` on one line, or a block closed by a column-0 `}`.
const declaration = /^type (IpcLike|IpcMainLike|LearnKernelIpc)(<Event>)? = \{(?:[^\n]*\}$|\n(?:.*\n)*?\}$)/mu
const eventOf = (block, member) => {
  const match = block.match(new RegExp(`${member}: \\(channel: string, listener: \\((?:_?event: (.+?))?(?:, \\.\\.\\.args: unknown\\[\\])?\\) =>`, 'u'))
  if (!match) return null
  return match[1] ?? 'unknown'
}
let changed = 0
for (const file of files) {
  const full = path.join(repoRoot, file)
  const text = readFileSync(full, 'utf8')
  const match = text.match(declaration)
  if (!match) { console.log(`${file}: no declaration`); continue }
  const [block, name, generic = ''] = match
  const invokeEvent = eventOf(block, 'handle')
  const messageEvent = eventOf(block, 'on')
  const members = [invokeEvent && "'handle'", messageEvent && "'on'"].filter(Boolean).join(' | ')
  const params = messageEvent ? `${invokeEvent ?? 'unknown'}, ${messageEvent}` : invokeEvent
  const replacement = `type ${name}${generic} = Pick<TrustedIpcMain<${params}>, ${members}>`
  const importPath = path.relative(path.dirname(full), path.join(repoRoot, 'electron/trustedIpc')).replace(/^(?!\.)/u, './')
  let next = text.replace(block, replacement)
  const lastImport = [...next.matchAll(/^import .*$/gmu)].pop()
  const at = lastImport.index + lastImport[0].length
  next = `${next.slice(0, at)}\nimport type { TrustedIpcMain } from '${importPath}'${next.slice(at)}`
  console.log(`${file}: ${replacement}`)
  changed += 1
  if (write) writeFileSync(full, next)
}
console.log(`${changed} files`)
