/**
 * Where the Learn runtime and the packs live in this repo (docs/learn/pack-contract.md). Mirrors
 * python/learn/learn_paths.py. Each pack is a folder under packs/:
 *   packs/<id>/pack.toml   identity     packs/<id>/content/   text     packs/<id>/python/   teaching modules
 * The runtime (minitorch, lab.py, the checker) stays in python/learn/.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const packsRoot = path.join(repoRoot, 'packs')
export const runtimePythonDir = path.join(repoRoot, 'python', 'learn')

/** Every pack folder (one holding a pack.toml), sorted by id. */
export function packIds() {
  if (!fs.existsSync(packsRoot)) return []
  return fs.readdirSync(packsRoot)
    .filter((name) => fs.existsSync(path.join(packsRoot, name, 'pack.toml')))
    .sort()
}

export function packPaths(id = process.env.LEARN_PACK ?? 'ai') {
  const dir = path.join(packsRoot, id)
  return { id, dir, content: path.join(dir, 'content'), python: path.join(dir, 'python'), manifest: path.join(dir, 'pack.toml') }
}

/** The pack's teaching modules: every *.py directly in its python/ folder (nothing to register by hand). */
export function packPythonModules(id) {
  const { python } = packPaths(id)
  return fs.existsSync(python) ? fs.readdirSync(python).filter((name) => name.endsWith('.py')).sort() : []
}
