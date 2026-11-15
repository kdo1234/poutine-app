// A build skipped when its inputs are unchanged: hash the input files (plus extra strings), compare with the
// hash stamped next to the output after the last build. Used by scripts/build-sandbox-helper.mjs --if-changed.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function filesUnder(path) {
  if (!readdirSyncSafe(path)) return [path]
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => filesUnder(join(path, entry.name)))
}

function readdirSyncSafe(path) {
  try { readdirSync(path); return true } catch {
    // best-effort: a directory that cannot be listed is missing
    return false
  }
}

/** sha256 of the paths (files or folders, walked) relative to `root`, and of the `extra` strings. */
export function inputsHash(root, paths, extra = []) {
  const hash = createHash('sha256')
  for (const file of paths.flatMap(filesUnder).sort()) hash.update(file.slice(root.length)).update(readFileSync(file))
  for (const text of extra) hash.update(text)
  return hash.digest('hex')
}

/** True when `output` exists and `stampPath` holds `hash`. */
export function isUpToDate(output, stampPath, hash) {
  return existsSync(output) && existsSync(stampPath) && readFileSync(stampPath, 'utf8') === hash
}

export function writeStamp(stampPath, hash) {
  writeFileSync(stampPath, hash)
}

/** The hash of everything the sandbox helper build reads (see scripts/build-sandbox-helper.mjs --if-changed). */
export function sandboxHelperHash(root, config, env = process.env) {
  const packagePath = join(root, 'mac', 'SandboxHelper')
  return inputsHash(
    root,
    [join(packagePath, 'Sources'), join(packagePath, 'Package.swift'), join(root, 'scripts', 'build-sandbox-helper.mjs'), join(root, 'scripts', 'lib', 'codesignIdentity.mjs')],
    [env.POUTINE_HELPER_SIGN_IDENTITY ?? '', config],
  )
}
