// RULE-2: every generator that writes a committed artifact goes through here, so a clean tree is
// never touched (no mtime churn, nothing for a watcher or a build cache to rebuild).
import fs from 'node:fs'
import path from 'node:path'

/**
 * Write `content` to `file` (creating its folder) only when the bytes on disk differ.
 * @param {string} file
 * @param {string | Uint8Array} content
 * @returns {boolean} true when the file was written, false when it already had these bytes
 */
export function writeIfChanged(file, content) {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content)
  if (fs.existsSync(file) && bytes.equals(fs.readFileSync(file))) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return true
}

/**
 * `writeIfChanged` plus the line `generated:fix` reads: `Wrote <path>` for a file that changed, `Unchanged <path>` otherwise.
 * @param {string} file
 * @param {string | Uint8Array} content
 * @param {string} [root] the folder the printed path is relative to
 */
export function writeGeneratedFile(file, content, root = process.cwd()) {
  const written = writeIfChanged(file, content)
  console.log(`${written ? 'Wrote' : 'Unchanged'} ${path.relative(root, file).split(path.sep).join('/')}`)
  return written
}
