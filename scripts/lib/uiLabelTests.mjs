// Tests that query a user-facing string by text. `vitest related` follows imports, and a label is not an
// import, so a renamed menu label reaches the tests that look it up by name only through this picker:
// it reads the strings a change removed or edited (JSX text, aria-label/title/label props, registry
// label fields, catalogs), then one git grep over the test files picks those that contain them.
import { markdownTextLines } from '../../src/domain/markdownLineEndings.ts'

/** The most strings one change may look up; past it the picker widens to the whole suite. */
export const labelStringCap = 40

/** A string naming more test files than this is too generic to signal a rename; it is left out and named. */
export const genericTestCap = 15

const sourceFile = /\.(?:tsx?|jsx?|mjs|ya?ml|toml|json)$/u
const testPath = /(?:\.(?:test|spec|e2e)\.[cm]?[jt]sx?$|(?:^|\/)tests\/)/u
const propPattern = /\b(?:aria-label|aria-description|title|label|tooltip|placeholder|alt|rawLabel)\s*=\s*(?:\{\s*)?(["'`])((?:(?!\1).)+)\1/gu
const fieldPattern = /\b(?:label|title|tooltip|placeholder|ariaLabel|rawLabel|name|text|description|[a-zA-Z]+Label)\s*:\s*(["'`])((?:(?!\1).)+)\1/gu
const catalogPattern = /^\s*(?:label|title|tooltip|placeholder|name|text)\s*[:=]\s*(\S.*)$/u
const bareLiteralPattern = /^\s*(["'`])((?:(?!\1).)+)\1,?\s*$/u
const bareTextPattern = /^[A-Z][A-Za-z' ]*[a-z]$/u
const jsxTextPattern = />(?=[^<>{}=;]*[A-Za-z])([^<>{}=;]+)</gu

/** True for a string that reads as user-facing text rather than an identifier, path, class list or template. */
export function looksLikeUiText(text) {
  const value = text.trim()
  if (value.length < 4 || value.length > 80 || !/[A-Za-z]/u.test(value)) return false
  if (value.includes('${') || /[\\/]/u.test(value) || /^[a-z][\w.-]*$/u.test(value)) return false
  if (/^[\w.-]+(?:\s[\w.-]+)*$/u.test(value) && !/^[A-Z]/u.test(value) && !value.includes(' ')) return false
  return true
}

function stringsOf(line, catalog, jsx = false) {
  const found = []
  for (const pattern of [propPattern, fieldPattern]) for (const match of line.matchAll(pattern)) found.push(match[2])
  for (const match of line.matchAll(jsxTextPattern)) found.push(match[1])
  const bare = bareLiteralPattern.exec(line)
  if (bare) found.push(bare[2])
  if (jsx) {
    const text = line.trim()
    if (bareTextPattern.test(text)) found.push(text)
  }
  if (catalog) {
    const value = catalog.exec(line.trimEnd())?.[1]
    if (value) found.push(value.replace(/^(["'])(.*)\1$/u, '$2'))
  }
  return found.map((text) => text.trim()).filter(looksLikeUiText)
}

/**
 * The user-facing strings a unified diff removed or edited: found on a removed line of a non-test
 * source file and not on an added line of the same file (a string kept on a moved line selects nothing).
 */
export function removedUiStrings(diffText) {
  const removed = new Set()
  let file = ''
  let gone = []
  let kept = new Set()
  const flush = () => {
    for (const text of gone) if (!kept.has(text)) removed.add(text)
    gone = []
    kept = new Set()
  }
  for (const line of markdownTextLines(diffText)) {
    if (line.startsWith('diff --git ')) {
      flush()
      file = line.split(' b/').pop() ?? ''
      continue
    }
    if (line.startsWith('---') || line.startsWith('+++') || !sourceFile.test(file) || testPath.test(file)) continue
    const catalog = /\.(?:ya?ml|toml)$/u.test(file) ? catalogPattern : null
    const jsx = /\.[jt]sx$/u.test(file)
    if (line.startsWith('-')) gone.push(...stringsOf(line.slice(1), catalog, jsx))
    else if (line.startsWith('+')) for (const text of stringsOf(line.slice(1), catalog, jsx)) kept.add(text)
  }
  flush()
  return [...removed].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/**
 * The test files holding a string the change removed. `grep(strings)` returns a Map of each string to
 * the test paths naming it. Past `cap` strings the first `cap` are looked up and the note says so; a
 * string naming more than `generic` files is left out and named in the note.
 */
export async function labelTestSelection(diffText, grep, cap = labelStringCap, generic = genericTestCap) {
  const all = removedUiStrings(diffText)
  if (all.length === 0) return { tests: [], strings: 0, widened: false, note: '' }
  const strings = all.slice(0, cap)
  const found = await grep(strings)
  const skipped = []
  const tests = new Set()
  for (const text of strings) {
    const files = found.get(text) ?? []
    if (files.length > generic) skipped.push(`${text} (${files.length} files)`)
    else for (const file of files) tests.add(file)
  }
  const sorted = [...tests].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  const notes = [`${strings.length} changed UI strings, ${sorted.length} test files name them`]
  if (all.length > cap) notes.push(`first ${cap} of ${all.length} strings`)
  if (skipped.length) notes.push(`skipped generic: ${skipped.join(', ')}`)
  return { tests: sorted, strings: strings.length, widened: false, note: notes.join('; ') }
}

/** An extended regex for `text` standing alone in a test: between quotes, a regex anchor, a slash or a tag edge. */
export function quotedPattern(text) {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return `(^|["'\`/>^])${escaped}($|["'\`/<$])`
}

/** One case-insensitive git grep over the test files for a batch of strings: a Map of each string to the test paths naming it. */
export async function gitGrepTests(git, strings, tree = '') {
  const args = ['grep', '-o', '-i', '-E', ...strings.flatMap((text) => ['-e', quotedPattern(text)]), ...(tree ? [tree] : []), '--', ':(glob)**/*.test.*', ':(glob)**/*.spec.*', ':(glob)**/*.e2e.*', ':(exclude).claude/**']
  const result = await git(args)
  // git grep exits 1 when nothing matches.
  if (result.code !== 0 && result.code !== 1) throw new Error(`git grep failed (${result.code})`)
  const out = result.code === 0 ? result.stdout : ''
  const found = new Map(strings.map((text) => [text, new Set()]))
  const lowered = strings.map((text) => [text, text.toLowerCase()])
  for (const line of markdownTextLines(out)) {
    const split = line.indexOf(':', tree ? tree.length + 1 : 0)
    if (split < 0) continue
    const file = line.slice(tree ? tree.length + 1 : 0, split)
    const match = line.slice(split + 1).toLowerCase()
    for (const [text, low] of lowered) if (match.length - low.length <= 2 && match.includes(low)) found.get(text).add(file)
  }
  return new Map([...found].map(([text, files]) => [text, [...files]]))
}

/**
 * The diff being gated: on the hook's snapshot the parent against it, otherwise HEAD against the index. Null when git fails.
 * `git` runs one git command: `(args) => Promise<{ code, stdout }>` (scripts/gate.mjs passes its `run`).
 */
export async function gatedDiff(git, snapshotSubject) {
  const stdout = async (args) => {
    const result = await git(args)
    if (result.code !== 0) throw new Error(`git ${args[0]} failed (${result.code})`)
    return result.stdout
  }
  try {
    const onSnapshot = (await stdout(['log', '-1', '--format=%s'])).startsWith(snapshotSubject)
    return await stdout(['diff', '-U0', '--no-renames', ...(onSnapshot ? ['HEAD^', 'HEAD'] : ['--cached'])])
  } catch {
    // best-effort: a diff that git cannot show is skipped
    return null
  }
}

/** `labelTestSelection` over the gated change; a diff that cannot be read widens. */
export async function gitLabelTests(git, snapshotSubject, cap = labelStringCap, testCap = genericTestCap) {
  const diff = await gatedDiff(git, snapshotSubject)
  if (diff === null) return { tests: [], strings: 0, widened: true, note: 'change diff unreadable, whole suite' }
  return labelTestSelection(diff, (strings) => gitGrepTests(git, strings), cap, testCap)
}
