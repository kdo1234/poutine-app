/**
 * Item 58 (X6): a setVaultErrors entry that carries error text is built by the entry owner
 * (src/services/vaultFileErrorMessage.ts): `{ path: P, message: failed.message }` (a mutation
 * report's failed save) becomes vaultWriteFailureEntry(P, failed), and
 * `{ path: P, message: errorMessageOr(error, F) }` (a failure that is not a vault write)
 * becomes appErrorEntry(P, error, F). Run once from the repo root:
 *   node scripts/dev/codemods/58-app-error-entry.mjs [--dry]
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const owner = 'src/services/vaultFileErrorMessage'
const dry = process.argv.includes('--dry')

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name)) out.push(path)
  }
  return out
}

// `path` shorthand or `path: <expr>` (no nested braces), then the message.
const pathPart = String.raw`path(?:: ([^{}\n]+?))?`
const failedSite = new RegExp(String.raw`\{ ${pathPart}, message: failed\.message \}`, 'gu')
const otherSite = new RegExp(String.raw`\{ ${pathPart}, message: errorMessageOr\((\w+), ('[^'\n]*'|\w+)\) \}`, 'gu')

function addImport(text, file, name) {
  const specifier = relative(dirname(file), owner).replace(/^(?!\.)/u, './')
  const existing = new RegExp(String.raw`import \{([^}]*)\} from '${specifier.replaceAll('.', String.raw`\.`)}'`, 'u')
  if (existing.test(text)) {
    return text.replace(existing, (match, names) => names.includes(name) ? match : `import { ${[...names.split(',').map((n) => n.trim()).filter(Boolean), name].join(', ')} } from '${specifier}'`)
  }
  return `import { ${name} } from '${specifier}'\n${text}`
}

function dropUnused(text, name) {
  if (new RegExp(String.raw`\b${name}\(`, 'u').test(text)) return text
  return text.replace(new RegExp(String.raw`import \{([^}]*)\} from '([^']*domain/errors(?:\.ts)?)'\n`, 'u'), (match, names, from) => {
    const list = names.split(',').map((n) => n.trim()).filter(Boolean)
    if (!list.includes(name)) return match
    const kept = list.filter((n) => n !== name)
    return kept.length ? `import { ${kept.join(', ')} } from '${from}'\n` : ''
  })
}

let total = 0
for (const file of sources('src')) {
  const before = readFileSync(file, 'utf8')
  if (!before.includes('setVaultErrors(')) continue
  let count = 0
  let after = before
    .replace(failedSite, (_m, path) => { count += 1; return `vaultWriteFailureEntry(${path ?? 'path'}, failed)` })
  const usesFailure = after !== before
  const mid = after
  after = after.replace(otherSite, (_m, path, error, fallback) => { count += 1; return `appErrorEntry(${path ?? 'path'}, ${error}, ${fallback})` })
  const usesOther = after !== mid
  if (!count) continue
  if (usesFailure) after = addImport(after, file, 'vaultWriteFailureEntry')
  if (usesOther) after = addImport(after, file, 'appErrorEntry')
  after = dropUnused(after, 'errorMessageOr')
  total += count
  console.log(`${file}: ${count}`)
  if (!dry) writeFileSync(file, after)
}
console.log(`${dry ? 'would update' : 'updated'} ${total} sites`)
