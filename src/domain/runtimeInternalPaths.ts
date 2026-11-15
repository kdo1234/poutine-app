/**
 * App-internal runtime files that live inside a vault but are never vault content: the
 * runtime diagnostics log (and its tail/last-action files), usage logs and the instance-owner
 * lock. The device index lives outside every vault (READ-6). Writing them must never be
 * reported as a vault change — a diagnostics append reported as a change and then logged as
 * another diagnostic is an endless write→event→write loop (it kept the iOS app from ever going idle).
 *
 * The directory prefixes and exact files are shared/contracts/runtime-internal/paths.json.
 * Swift reads the same list from MobileRuntimeInternalPaths.generated.swift (RULE-2).
 */
import runtimeInternalPaths from '../../shared/contracts/runtime-internal/paths.json' with { type: 'json' }
import { slashPath } from './vaultPathIdentity'
import { trimTrailingAny, trimLeadingAny } from './trailingTrim.ts'

const runtimeInternalDirectories = runtimeInternalPaths.directories
const runtimeInternalFiles = new Set<string>(runtimeInternalPaths.files)

/** The runtime diagnostics files, matched as a path segment so absolute or folder-prefixed spellings match too. */
export function isRuntimeDiagnosticPath(path: string): boolean {
  const normalized = slashPath(path)
  return normalized.startsWith('.poutine/diagnostics/') || normalized.includes('/.poutine/diagnostics/')
}

/**
 * Whether a path is an app-internal runtime file. Vault-relative, absolute and
 * folder-prefixed spellings (`PoutineVault/.poutine/diagnostics/…`) all match: the check
 * looks at the part from the last `.poutine/` segment on.
 */
export function isRuntimeInternalVaultPath(path: string): boolean {
  const normalized = `/${trimLeadingAny(slashPath(path), '/')}`
  const segment = normalized.lastIndexOf('/.poutine/')
  if (segment < 0) return false
  const fromPoutine = normalized.slice(segment + 1)
  return runtimeInternalDirectories.some((directory) => fromPoutine.startsWith(directory)) || runtimeInternalFiles.has(fromPoutine)
}

/**
 * A native watcher event's path relative to its vault root, computed once at the bridge
 * boundary: the absolute `path` is authoritative when it lies under `root` (or its iOS
 * `/private` alias); otherwise the reported `relativePath`, without leading slashes.
 */
export function vaultRootRelativePath(root: string, path: string, relativePath: string): string {
  const normalizedRoot = trimTrailingAny(slashPath(root), '/')
  const normalizedPath = slashPath(path)
  for (const alias of rootAliases(normalizedRoot)) {
    if (alias && normalizedPath.startsWith(`${alias}/`)) return normalizedPath.slice(alias.length + 1)
  }
  return trimLeadingAny(slashPath(relativePath), '/')
}

/** A root and its iOS `/private` alias. */
function rootAliases(root: string): string[] {
  if (root.startsWith('/private/')) return [root, root.slice('/private'.length)]
  if (root.startsWith('/')) return [root, `/private${root}`]
  return [root]
}
