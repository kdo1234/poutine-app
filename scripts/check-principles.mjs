#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// `npm run principles:check` (part of `npm test`): self-check of the
// "## Architecture Principles" section of docs/technical-guide.md. Every principle is one
// top-level bullet in a fixed format:
//
//   - **AREA-N Short imperative title.**
//     - Rule: one sentence that says "must" or "never".
//     - Why: one line.
//     - Violation example: one concrete line.
//     - Enforced by: the guard, test or lint rule (paths), or "review".
//     - Known gaps (AREA-N):            (optional)
//       - short bullets (60 words in all) naming the file or area. Ratchet `name`: N.
//     - See: links to the detailed sections.   (optional)
//
// It fails when
//   - a principle lacks an ID, an ID is duplicated, or the title is not a short sentence;
//   - a field is missing, unknown, repeated or out of order, or a Rule is not one
//     sentence with "must" or "never", or Why / Violation example run long;
//   - Known gaps is not labelled with its ID, is empty, or exceeds the length limit;
//   - a backticked file path or an npm script named under "Enforced by" or "Known gaps"
//     does not exist (`npm run x`, `x:check`-style script names), a token contains `..`,
//     or its real path leaves the repo;
//   - a ratchet listed there (`Ratchet \`name\`: N`) does not match its guard's cap in
//     config/principle-ratchets.json, or a cap there is not listed in the doc;
//   - an ID in config/principle-ids.json is missing from the doc (a whole principle was
//     deleted), the doc has an ID not listed there, or a retired ID has no reason or is
//     still (or again) in use. Removing a principle on purpose means moving its ID to
//     "retired" with the reason.
//   - a strict ratchet pin rose against HEAD (scripts/lib/ratchetPins.mjs: config/principle-ratchets.json
//     outside the `size` list and the strict concerns in
//     config/concern-owner-allowlist.json). Fix the code; only `npm run ratchets:measure` moves pins.
//
// The parsing and checks are pure (`checkPrinciples`) so scripts/check-principles.test.mjs
// can feed them fixtures; the CLI below supplies the real repo.

import { execFileSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyPinRaises, pinBaseRev, pinRedefined, readPinFiles, readPinFilesAt } from './lib/ratchetPins.mjs'

export const principlesHeading = '## Architecture Principles'
export const fieldOrder = ['Rule', 'Why', 'Violation example', 'Enforced by', 'Known gaps', 'See']
export const requiredFields = ['Rule', 'Why', 'Violation example', 'Enforced by']
export const limits = { titleWords: 9, oneLineChars: 200, gapWords: 60 }
export const principleIdsFile = 'config/principle-ids.json'

const headPattern = /^- \*\*([A-Z]+-\d+) (.+?)\*\*$/u
const loneIdPattern = /^- \*\*([A-Z]+-\d+)\s/u
const fieldPattern = /^- (Rule|Why|Violation example|Enforced by|Known gaps(?: \([^)]*\))?|See|[A-Z][A-Za-z ]*?):\s*(\S.*|)$/u
const ratchetPattern = /Ratchet `([a-z0-9-]+)`: (\d+(?:\.\d+)?)\.?/gu
const fileExtension = /\.(?:ts|tsx|js|mjs|cjs|json|md|ya?ml|toml|swift|css|html|py|sh)$/u
const scriptNamePattern = /^[a-z][a-z0-9-]*(?::[a-z0-9-]+)+$/u

/** The text of the Architecture Principles section (up to the next `## ` heading). */
export function principlesSection(markdown) {
  const start = markdown.indexOf(`\n${principlesHeading}\n`)
  if (start < 0) return null
  const body = markdown.slice(start + principlesHeading.length + 2)
  const end = body.search(/^## /mu)
  return end < 0 ? body : body.slice(0, end)
}

/** Each top-level bullet of the section: its head line and indented lines (with indent). */
export function principleBullets(section) {
  const bullets = []
  for (const line of splitLines(section)) {
    if (line.startsWith('- ')) bullets.push({ head: line.trimEnd(), lines: [] })
    else if (bullets.length > 0 && bullets.at(-1) && /^\s+\S/u.test(line)) {
      bullets.at(-1).lines.push({ indent: line.length - line.trimStart().length, text: line.trim() })
    } else if (line.trim() !== '' && !line.startsWith('#')) bullets.push(null) // a paragraph ends the bullet
  }
  return bullets.filter(Boolean)
}

/**
 * The fields of a principle: `- Name: text` lines at the first indent level, with the
 * deeper `- item` lines (Known gaps bullets) as their items. A continuation line without
 * a dash joins the previous item or field.
 */
export function principleFields(bullet) {
  const fields = []
  const stray = []
  const baseIndent = Math.min(...bullet.lines.map((line) => line.indent))
  for (const line of bullet.lines) {
    const field = fields.at(-1)
    if (line.indent === baseIndent && line.text.startsWith('- ')) {
      const match = fieldPattern.exec(line.text)
      if (match) fields.push({ name: match[1], text: match[2].trim(), items: [] })
      else stray.push(line.text)
    } else if (line.indent > baseIndent && line.text.startsWith('- ') && field) {
      field.items.push(line.text.slice(2).trim())
    } else if (field) {
      if (field.items.length > 0) field.items[field.items.length - 1] += ` ${line.text}`
      else field.text = `${field.text} ${line.text}`.trim()
    } else {
      stray.push(line.text)
    }
  }
  return { fields, stray }
}

function backticked(text) {
  return [...text.matchAll(/`([^`]+)`/gu)].map((match) => match[1].trim())
}

/** Prose with code spans collapsed to one placeholder word and links to their text. */
function prose(text) {
  return linkTexts(text.replace(/`[^`]*`/gu, 'CODE'))
}

/** `text.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')` in one pass: each `[text](target)` becomes its text. */
export function linkTexts(text) {
  let out = ''
  let from = 0
  let open = text.indexOf('[')
  while (open >= 0) {
    const close = text.indexOf(']', open + 1)
    if (close < 0) break
    if (text[close + 1] !== '(') {
      open = text.indexOf('[', close + 1)
      continue
    }
    const end = text.indexOf(')', close + 2)
    if (end < 0) break
    out += text.slice(from, open) + text.slice(open + 1, close)
    from = end + 1
    open = text.indexOf('[', from)
  }
  return out + text.slice(from)
}

/** Words, counting a code span or link as one word, ignoring "Ratchet `name`: N." phrases. */
export function wordCount(text) {
  return prose(text.replace(ratchetPattern, '')).split(/\s+/u).filter((word) => /[A-Za-z0-9]/u.test(word)).length
}

/** Sentence ends (". ", "! ", "? " or a final stop) outside code spans and link targets. */
export function sentenceCount(text) {
  return (prose(text).trim().match(/[.!?](?=\s|$)/gu) ?? []).length
}

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '[^/]*')
  return new RegExp(`^${escaped}$`, 'u')
}

/**
 * Classifies a backticked token: a repo path (has a `/` under a top-level repo entry, or is
 * a bare file name with a known extension), an npm script name, or neither.
 */
export function classifyToken(token, repo) {
  if (/[<>…\s]/u.test(token) || token.startsWith('@')) return null
  if (scriptNamePattern.test(token)) return { type: 'script', name: token }
  if (token.includes('/')) {
    if (token.includes('..')) return { type: 'path', path: token, outside: true }
    const clean = token.replace(/\/$/u, '')
    const top = clean.split('/')[0]
    if (!repo.topLevelEntries.has(top)) return null
    return { type: 'path', path: clean }
  }
  if (fileExtension.test(token) && !token.includes('*')) return { type: 'basename', name: token }
  return null
}

function checkFormat(id, title, fields, stray) {
  const problems = []
  if (!title.endsWith('.')) problems.push(`${id}: the title must be a short sentence ending in "." ("**${id} Do the thing.**").`)
  if (wordCount(title) > limits.titleWords) problems.push(`${id}: the title has ${wordCount(title)} words (at most ${limits.titleWords}); move detail into the Rule.`)
  for (const line of stray) problems.push(`${id}: unexpected line "${line.slice(0, 60)}" (use "- Rule:", "- Why:", "- Violation example:", "- Enforced by:", "- Known gaps (${id}):", "- See:").`)
  const names = fields.map((field) => (field.name.startsWith('Known gaps') ? 'Known gaps' : field.name))
  for (const [index, name] of names.entries()) {
    if (!fieldOrder.includes(name)) problems.push(`${id}: unknown field "${name}:" (fields: ${fieldOrder.join(', ')}).`)
    else if (names.indexOf(name) !== index) problems.push(`${id}: "${name}:" appears twice.`)
  }
  for (const name of requiredFields) {
    if (!names.includes(name)) problems.push(`${id}: no "${name}:" line${name === 'Enforced by' ? ' (write "Enforced by: review." if nothing enforces it)' : ''}.`)
  }
  const known = names.filter((name) => fieldOrder.includes(name))
  const sorted = [...known].sort((a, b) => fieldOrder.indexOf(a) - fieldOrder.indexOf(b))
  if (known.join('|') !== sorted.join('|')) problems.push(`${id}: fields out of order (${fieldOrder.join(', ')}).`)

  const field = (name) => fields.find((entry) => entry.name === name || (name === 'Known gaps' && entry.name.startsWith('Known gaps')))
  const rule = field('Rule')
  if (rule) {
    if (!/\b(?:must|never)\b/u.test(prose(rule.text))) problems.push(`${id}: the Rule must say "must" or "never".`)
    if (sentenceCount(rule.text) !== 1 || !/[.!?]$/u.test(rule.text)) problems.push(`${id}: the Rule must be exactly one sentence (split a second rule into its own principle).`)
  }
  for (const name of ['Why', 'Violation example']) {
    const entry = field(name)
    if (!entry) continue
    if (entry.text === '') problems.push(`${id}: empty "${name}:" line.`)
    if (entry.items.length > 0 || entry.text.length > limits.oneLineChars) problems.push(`${id}: "${name}:" must be one line of at most ${limits.oneLineChars} characters.`)
  }
  const enforced = field('Enforced by')
  if (enforced && enforced.text === '') problems.push(`${id}: empty "Enforced by:" line.`)
  const gaps = field('Known gaps')
  if (gaps) {
    if (gaps.name !== `Known gaps (${id})`) problems.push(`${id}: Known gaps must be labelled "Known gaps (${id}):".`)
    if (gaps.text !== '') problems.push(`${id}: list Known gaps as bullets under "Known gaps (${id}):", not on the label line.`)
    if (gaps.items.length === 0) problems.push(`${id}: "Known gaps (${id}):" has no bullets (remove it when the last gap closes).`)
    const words = gaps.items.reduce((sum, item) => sum + wordCount(item), 0)
    if (words > limits.gapWords) problems.push(`${id}: Known gaps run ${words} words (at most ${limits.gapWords}); move history and detail to the linked section.`)
  }
  return problems
}

/**
 * @param {string} markdown docs/technical-guide.md
 * @param {{ topLevelEntries: Set<string>, files: string[], exists: (p: string) => boolean,
 *           scripts: Set<string>, ratchets: Record<string, number> }} repo
 * @returns {string[]} problems
 */
export function checkPrinciples(markdown, repo) {
  const section = principlesSection(markdown)
  if (section === null) return [`docs/technical-guide.md has no "${principlesHeading}" section.`]
  const problems = []
  const seen = new Set()
  const basenames = new Set(repo.files.map((file) => file.split('/').pop()))
  const listedRatchets = new Map()

  for (const bullet of principleBullets(section)) {
    const head = headPattern.exec(bullet.head)
    const id = head?.[1] ?? loneIdPattern.exec(bullet.head)?.[1]
    const label = id ?? bullet.head.slice(0, 60)
    if (!id) {
      problems.push(`Principle without an ID (start the bullet with **AREA-N Title.**): ${label}`)
      continue
    }
    if (seen.has(id)) problems.push(`Duplicate principle ID ${id}.`)
    seen.add(id)
    if (!head) problems.push(`${id}: the head line must be only "- **${id} Title.**" (put the text in the fields below it).`)
    const { fields, stray } = principleFields(bullet)
    problems.push(...checkFormat(id, head?.[2] ?? '', fields, stray))

    const checked = fields.filter((field) => field.name === 'Enforced by' || field.name.startsWith('Known gaps'))
      .flatMap((field) => [field.text, ...field.items])
    for (const line of checked) {
      for (const match of line.matchAll(/\bnpm run ([a-z][a-z0-9:-]*)/gu)) {
        if (!repo.scripts.has(match[1])) problems.push(`${label}: npm script "${match[1]}" does not exist.`)
      }
      for (const token of backticked(line)) {
        const kind = classifyToken(token, repo)
        if (!kind) continue
        if (kind.type === 'script' && !repo.scripts.has(kind.name)) problems.push(`${label}: npm script \`${kind.name}\` does not exist.`)
        if (kind.type === 'path') {
          if (kind.outside) {
            problems.push(`${label}: path \`${token}\` is outside the repo.`)
            continue
          }
          const found = kind.path.includes('*') ? repo.files.some((file) => globToRegExp(kind.path).test(file)) : repo.exists(kind.path)
          if (!found) problems.push(`${label}: path \`${token}\` does not exist.`)
          else if (!kind.path.includes('*') && repo.contained && !repo.contained(kind.path)) problems.push(`${label}: path \`${token}\` is outside the repo.`)
        }
        if (kind.type === 'basename' && !basenames.has(kind.name)) problems.push(`${label}: file \`${token}\` does not exist in the repo.`)
      }
      for (const match of line.matchAll(ratchetPattern)) listedRatchets.set(match[1], { value: Number(match[2]), label })
    }
  }

  for (const [name, { value, label }] of listedRatchets) {
    if (!(name in repo.ratchets)) problems.push(`${label}: ratchet \`${name}\` has no cap in config/principle-ratchets.json.`)
    else if (repo.ratchets[name] !== value) problems.push(`${label}: ratchet \`${name}\` is ${value} in the doc but ${repo.ratchets[name]} in config/principle-ratchets.json (its guard).`)
  }
  for (const name of Object.keys(repo.ratchets)) {
    if (!listedRatchets.has(name)) problems.push(`Ratchet \`${name}\` in config/principle-ratchets.json is not listed in the principles ("Ratchet \`${name}\`: N").`)
  }
  if (repo.principleIds) problems.push(...checkPrincipleIds(seen, repo.principleIds))
  return problems
}

/**
 * The doc's principle IDs against the committed registry (config/principle-ids.json), so a
 * principle can't disappear unnoticed: every registered ID must be in the doc, every doc
 * ID must be registered, and a removal is a deliberate move to `retired` with a reason.
 *
 * @param {Set<string>} docIds
 * @param {{ ids: string[], retired: Record<string, string> }} registry
 */
export function checkPrincipleIds(docIds, registry) {
  const problems = []
  const listed = new Set()
  for (const id of registry.ids) {
    if (listed.has(id)) problems.push(`${id}: listed twice in ${principleIdsFile}.`)
    listed.add(id)
  }
  for (const id of listed) {
    if (!docIds.has(id)) problems.push(`${id}: principle is listed in ${principleIdsFile} but missing from the doc; restore it, or retire it on purpose by moving its ID to "retired" with the reason.`)
  }
  for (const id of docIds) {
    if (!listed.has(id) && !(id in registry.retired)) problems.push(`${id}: principle is not listed in ${principleIdsFile}; add its ID to "ids".`)
  }
  for (const [id, reason] of Object.entries(registry.retired)) {
    if (typeof reason !== 'string' || reason.trim() === '') problems.push(`${id}: retired in ${principleIdsFile} without a reason.`)
    if (docIds.has(id) || listed.has(id)) problems.push(`${id}: retired in ${principleIdsFile} but still in use; a retired ID is never reused.`)
  }
  return problems
}

/** True when `relative` exists and its real path stays under `root`. A `..` segment never does. */
export function pathStaysInRepo(root) {
  const rootReal = realpathSync(root)
  return (relative) => {
    if (relative.includes('..')) return false
    try {
      const real = realpathSync(path.resolve(root, relative))
      const fromRoot = path.relative(rootReal, real)
      return fromRoot !== '..' && !fromRoot.startsWith(`..${path.sep}`) && !path.isAbsolute(fromRoot)
    } catch {
      // best-effort: a path that cannot be resolved is outside the repo
      return false
    }
  }
}

export function loadRepo(root) {
  const files = splitLines(execFileSync(gitBin, ['ls-files'], { cwd: root, encoding: 'utf8' })).filter(Boolean)
  const packageJson = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  const ratchetFile = JSON.parse(readFileSync(path.join(root, 'config/principle-ratchets.json'), 'utf8'))
  const idFile = JSON.parse(readFileSync(path.join(root, principleIdsFile), 'utf8'))
  return {
    topLevelEntries: new Set(files.map((file) => file.split('/')[0])),
    files,
    exists: (relative) => existsSync(path.join(root, relative)),
    contained: pathStaysInRepo(root),
    scripts: new Set(Object.keys(packageJson.scripts ?? {})),
    ratchets: Object.fromEntries(Object.entries(ratchetFile).filter(([, value]) => typeof value === 'number')),
    principleIds: { ids: idFile.ids ?? [], retired: idFile.retired ?? {} },
  }
}

if (import.meta.main) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const baseRev = pinBaseRev(root)
  const pins = classifyPinRaises(readPinFilesAt(root, baseRev), readPinFiles(root), pinRedefined(root, baseRev))
  for (const note of pins.allowed) console.log(`principles:check: ${note}`)
  const problems = [
    ...checkPrinciples(readFileSync(path.join(root, 'docs/technical-guide.md'), 'utf8'), loadRepo(root)),
    ...pins.raises,
  ]
  if (problems.length > 0) {
    console.error('principles:check failed (docs/technical-guide.md#architecture-principles):')
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  console.log('Architecture principles: IDs (against config/principle-ids.json), format, enforcement, paths, scripts and ratchets check out, and no strict pin rose against HEAD.')
}
