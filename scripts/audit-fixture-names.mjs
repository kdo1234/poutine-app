import { splitLines } from './lib/splitLines.mjs'
// TEST-3: committed test data and docs use fake names. Four checks over every tracked text file:
// - a denylist of real-person-like names (`repoSpecificDenylist`, `commonRealNames`,
//   `vaultDerivedTerms`), with citations and author lists exempt;
// - a hashed denylist (`hashedDenyTerms`) for private names that must never be spelled out in
//   a committed file, this config included. Each word of a line (camelCase split too) is
//   salted, hashed and compared, everywhere, with no citation exemption;
// - real home directories: `/Users/<name>` unless `<name>` is in `allowedHomeDirNames`;
// - an allowlist for person-name fields (`firstName`, `lastName`, and `displayName` / `name`
//   on a person line): every word of the value must be an allowed fake name
//   (`allowedFixtureNames` or `allowedPersonNameValues`).
// Add a hashed term with `node scripts/audit-fixture-names.mjs --hash <term>`.
import { execFileSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path, { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { escapeRegExp } from '../src/domain/regExpEscape.ts'

const textExtensions = new Set([
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.json',
  '.jsonc',
  '.jsx',
  '.md',
  '.mjs',
  '.plist',
  '.py',
  '.sh',
  '.swift',
  '.toml',
  '.ts',
  '.tsx',
  '.txt',
  '.yaml',
  '.yml',
])

const configPath = 'config/allowed-fixture-terms.json'

export function hashTerm(term, salt) {
  return createHash('sha256').update(`${salt}:${normalizeTerm(term)}`).digest('hex')
}

export function buildRules(config) {
  const allowedNames = new Set((config.allowedFixtureNames ?? []).map(normalizeTerm))
  const allowedPersonNames = new Set([...allowedNames, ...(config.allowedPersonNameValues ?? []).map(normalizeTerm)])
  const denyTerms = unique([
    ...(config.repoSpecificDenylist ?? []),
    ...(config.commonRealNames ?? []),
    ...(config.vaultDerivedTerms ?? []),
  ]).filter((term) => !allowedNames.has(normalizeTerm(term)))
  const deniedNames = new Set(denyTerms.map(normalizeTerm))
  const denyPatterns = denyTerms.map((term) => ({
    term,
    pattern: new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(term)}(?![A-Za-z0-9_])`, 'iu'),
    // A real author in a citation is not a fixture: "Jordan 2024", "Jordan et al. 2024", "Jordan & Kim, 2024".
    citation: new RegExp(
      `(?<![A-Za-z0-9_])${escapeRegExp(term)}(?:,?\\s+(?:et al\\.?|&|and)(?:\\s+[A-Z][A-Za-z'-]*)?)?,?\\s+\\(?(?:19|20)\\d{2}\\b`,
      'u',
    ),
  }))
  const deviceIdPrefixes = config.deviceIdPrefixes ?? []
  const hashed = config.hashedDenyTerms ?? { salt: '', hashes: [] }
  return {
    allowedNames,
    allowedPersonNames,
    deniedNames,
    denyPatterns,
    deviceIdPattern: deviceIdPrefixes.length > 0
      ? new RegExp(`\\b(?:${deviceIdPrefixes.map(escapeRegExp).join('|')})_([a-z][a-z0-9-]*)\\b`, 'giu')
      : null,
    hashSalt: hashed.salt,
    hashedTerms: new Set(hashed.hashes ?? []),
    hashCache: new Map(),
    allowedHomeDirNames: new Set((config.allowedHomeDirNames ?? []).map(normalizeTerm)),
    ignoredPaths: new Set(config.ignoredPaths ?? []),
    // Whole directories of third-party data (e.g. the Learn pack's real paper authors and
    // Shakespeare corpus) where person-like names are citations, not fixtures. The hashed
    // denylist and the home-directory check still run there.
    ignoredPathPrefixes: config.ignoredPathPrefixes ?? [],
  }
}

// An author list, e.g. a paper citation's `authors = ["John S. Bridle"]`.
const authorListPattern = /\bauthors?\s*[=:]/iu
const homeDirPattern = /\/Users\/([A-Za-z0-9][A-Za-z0-9._-]*)/gu
const personFieldPattern = /\b(firstName|lastName|first_name|last_name|displayName|display_name|name)\b["']?\s*[:=]\s*(['"`])((?:(?!\2)[^\\])*)\2/gu
const alwaysPersonFields = new Set(['firstName', 'lastName', 'first_name', 'last_name'])
// A line that builds a person: an `id` of `person_…`, `kind: 'person'` or `type: .person`.
const personLinePattern = /\bid\b["']?\s*[:=]\s*['"`]person_|\b(?:kind|type)\b["']?\s*[:=]\s*['"`.]?person['"`]?(?![\w-])/u
// Names are capitalised (or in a script without case); lowercase values are field keys and search text.
const nameWordPattern = /^(?:\p{Lu}|\p{Lo})/u
// The BCP 47 calendar id inside a locale tag's `-u-` extension ("en-US-u-ca-gregory", "u-nu-latn-ca-gregory"):
// a calendar name, not a person. Only the id itself is skipped; the rest of the line is still scanned.
const localeCalendarIdPattern = /(?<![A-Za-z0-9])(u(?:-[A-Za-z0-9]{2,8})*?-ca-)[A-Za-z0-9]{3,8}/gu

export function auditText(file, text, rules) {
  const findings = []
  const nameChecks = !rules.ignoredPathPrefixes.some((prefix) => file.startsWith(prefix))
  const lines = text.split(/\r?\n/u)
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]
    const add = (term, reason, shown = line) => findings.push({ file, line: lineIndex + 1, term, reason, text: shown.trim() })

    const masked = maskHashedTerms(line, rules)
    if (masked !== line) add('[hashed term]', 'private name (hashed denylist)', masked)

    for (const match of line.matchAll(homeDirPattern)) {
      if (!rules.allowedHomeDirNames.has(normalizeTerm(match[1]))) add(`/Users/${match[1]}`, 'real home directory')
    }

    if (!nameChecks) continue

    const nameLine = line.replace(localeCalendarIdPattern, '$1')
    for (const { term, pattern, citation } of rules.denyPatterns) {
      if (pattern.test(nameLine) && !authorListPattern.test(nameLine) && !citation.test(nameLine)) {
        add(term, 'unapproved fixture/person-like name')
      }
    }
    if (rules.deviceIdPattern) {
      for (const match of line.matchAll(rules.deviceIdPattern)) {
        const suffix = match[1]
        if (!suffix || rules.allowedNames.has(normalizeTerm(suffix)) || !rules.deniedNames.has(normalizeTerm(suffix))) continue
        add(match[0], 'personal-looking device id')
      }
    }

    const personLine = personLinePattern.test(line)
    for (const match of line.matchAll(personFieldPattern)) {
      const [, field, , value] = match
      if (!alwaysPersonFields.has(field) && !personLine) continue
      if (value.includes('${') || value.includes('\\(')) continue
      for (const word of value.split(/[^\p{L}]+/u)) {
        if (nameWordPattern.test(word) && !rules.allowedPersonNames.has(normalizeTerm(word)) && !isHashedTerm(word, rules)) {
          add(word, 'person-name field outside the allowed fake names')
        }
      }
    }
  }
  return findings
}

/** The line with every word (or camelCase part) on the hashed denylist replaced by `***`. */
function maskHashedTerms(line, rules) {
  if (rules.hashedTerms.size === 0) return line
  return line.replace(/[\p{L}\p{N}]+/gu, (run) => {
    if (isHashedTerm(run, rules)) return '***'
    const parts = run.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u)
    return parts.length > 1 && parts.some((part) => isHashedTerm(part, rules))
      ? parts.map((part) => (isHashedTerm(part, rules) ? '***' : part)).join('')
      : run
  })
}

function isHashedTerm(word, rules) {
  const key = normalizeTerm(word)
  let hit = rules.hashCache.get(key)
  if (hit === undefined) {
    hit = rules.hashedTerms.has(hashTerm(key, rules.hashSalt))
    rules.hashCache.set(key, hit)
  }
  return hit
}

export function auditRepo(repoRoot) {
  const config = JSON.parse(readFileSync(path.join(repoRoot, configPath), 'utf8'))
  const rules = buildRules(config)
  const files = trackedFiles(repoRoot)
    .filter((file) => file !== configPath && !rules.ignoredPaths.has(file))
    .filter((file) => textExtensions.has(extname(file)))
  return files.flatMap((file) => auditText(file, readFileSync(path.join(repoRoot, file), 'utf8'), rules))
}

function trackedFiles(repoRoot) {
  // `ls-files` still names a path after it moves, until the move is committed.
  // Untracked sources are included so a name fails before that commit.
  const listed = [
    ...splitLines(execFileSync(gitBin, ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })),
    ...splitLines(execFileSync(gitBin, ['ls-files', '--others', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8' })),
  ]
  return [...new Set(listed.map((file) => file.trim()).filter(Boolean))]
    .filter((file) => existsSync(path.join(repoRoot, file)))
}

function unique(values) {
  return [...new Set(values)]
}

function normalizeTerm(value) {
  return String(value).normalize('NFC').toLowerCase()
}

if (import.meta.main) {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url))
  if (process.argv[2] === '--hash') {
    const config = JSON.parse(readFileSync(path.join(repoRoot, configPath), 'utf8'))
    for (const term of process.argv.slice(3)) console.log(hashTerm(term, config.hashedDenyTerms.salt))
    process.exit(0)
  }
  const findings = auditRepo(repoRoot)
  if (findings.length > 0) {
    console.error(`Fixture-name audit failed with ${findings.length} finding${findings.length === 1 ? '' : 's'}.\n`)
    for (const finding of findings) {
      console.error(`${finding.file}:${finding.line} ${finding.reason}: ${finding.term}`)
      console.error(`  ${finding.text}`)
    }
    console.error(`\nUse approved fixture names and /Users/example paths from ${configPath} or extend the scanner config deliberately (TEST-3).`)
    process.exit(1)
  }
}
