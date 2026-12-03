/**
 * The pinned coding-agent CLIs Poutine bundles (IN2): the OpenAI Codex
 * binary, the Claude Code native binary and the GitHub Copilot runtime. Each
 * resolves inside node_modules, which in a packaged app is inside `app.asar`.
 * electron-builder unpacks them (`build.asarUnpack` in package.json), but
 * spawning an `app.asar/...` path throws ENOTDIR even though `statSync`
 * says it is a file, so every path goes through `unpackedPath` and is passed
 * to its SDK explicitly (Codex `codexPathOverride`, Claude
 * `pathToClaudeCodeExecutable`, Copilot connection `path`).
 */
import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { CodingAgentId } from '../src/domain/codingAgentHarness'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { hostPlatform } from './platform/host'

/** Maps a path inside `app.asar/` to the same path in `app.asar.unpacked/`; any other path is returned as is. */
export function unpackedPath(filePath: string): string {
  const windows = filePath.includes('\\')
  const slashed = slashPath(filePath)
  const mapped = slashed.includes('/app.asar/') ? slashed.replaceAll('/app.asar/', '/app.asar.unpacked/') : slashed
  return windows ? mapped.split('/').join('\\') : mapped
}

/** Platform package and vendor triple for `@openai/codex-sdk` 0.163.0 `findCodexPath`. */
const codexPlatformPackage: Record<string, string> = {
  'linux:x64': '@openai/codex-linux-x64',
  'android:x64': '@openai/codex-linux-x64',
  'linux:arm64': '@openai/codex-linux-arm64',
  'android:arm64': '@openai/codex-linux-arm64',
  'darwin:x64': '@openai/codex-darwin-x64',
  'darwin:arm64': '@openai/codex-darwin-arm64',
  'win32:x64': '@openai/codex-win32-x64',
  'win32:arm64': '@openai/codex-win32-arm64',
}
const codexTargetTriple: Record<string, string> = {
  'linux:x64': 'x86_64-unknown-linux-musl',
  'android:x64': 'x86_64-unknown-linux-musl',
  'linux:arm64': 'aarch64-unknown-linux-musl',
  'android:arm64': 'aarch64-unknown-linux-musl',
  'darwin:x64': 'x86_64-apple-darwin',
  'darwin:arm64': 'aarch64-apple-darwin',
  'win32:x64': 'x86_64-pc-windows-msvc',
  'win32:arm64': 'aarch64-pc-windows-msvc',
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    // best-effort: a path that cannot be stated is not an installed program
    return false
  }
}

function executableName(name: string): string {
  return hostPlatform() === 'win32' ? `${name}.exe` : name
}

/** Package root of `platformPackage`, resolved from a file of the SDK package that depends on it. */
function platformPackageRoot(sdkFile: string, platformPackage: string): string {
  const require = createRequire(import.meta.url)
  return dirname(createRequire(require.resolve(sdkFile)).resolve(`${platformPackage}/package.json`))
}

function bundledFile(path: string, label: string): string {
  const unpacked = unpackedPath(path)
  if (!isRegularFile(unpacked)) throw new Error(`Unable to locate the pinned ${label}.`)
  return unpacked
}

/** The pinned Codex CLI the SDK spawns. */
export function codexCliExecutablePath(): string {
  const key = `${hostPlatform()}:${process.arch}`
  const platformPackage = codexPlatformPackage[key]
  const triple = codexTargetTriple[key]
  if (!platformPackage || !triple) throw new Error(`Unsupported platform: ${hostPlatform()} (${process.arch})`)
  const packageRoot = join(platformPackageRoot('@openai/codex/package.json', platformPackage), 'vendor', triple)
  if (!isRegularFile(unpackedPath(join(packageRoot, 'codex-package.json')))) throw new Error('Unable to locate the pinned Codex CLI.')
  return bundledFile(join(packageRoot, 'bin', executableName('codex')), 'Codex CLI')
}

/** The pinned Claude Code native binary of `@anthropic-ai/claude-agent-sdk`. */
export function claudeCodeExecutablePath(): string {
  const platformPackage = `@anthropic-ai/claude-agent-sdk-${hostPlatform()}-${process.arch}`
  return bundledFile(join(platformPackageRoot('@anthropic-ai/claude-agent-sdk', platformPackage), executableName('claude')), 'Claude Code CLI')
}

/** The pinned GitHub Copilot runtime wrapper of `@github/copilot-sdk` (it loads `runtime.node` beside it). */
export function copilotRuntimePath(): string {
  const platform = `${hostPlatform()}-${process.arch}`
  const root = platformPackageRoot('@github/copilot-sdk', `@github/copilot-sdk-${platform}`)
  return bundledFile(join(root, 'prebuilds', platform, executableName('copilot-runtime')), 'GitHub Copilot runtime')
}

/** True when the pinned SDK binary for this agent resolves to a file. A missing package is not installed. */
export function codingAgentBinaryInstalled(id: CodingAgentId): boolean {
  try {
    if (id === 'claude-code') claudeCodeExecutablePath()
    else if (id === 'copilot') copilotRuntimePath()
    else codexCliExecutablePath()
    return true
  } catch {
    // best-effort: a missing coding-agent package is not installed
    return false
  }
}
