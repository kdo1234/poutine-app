// The vault git-exclusion list (shared/vault-git-exclusions.json, RULE-1): paths never staged
// into the synced git history. The Swift side reads the same list, generated into
// `VaultGitExclusions.excludedPaths` (`GitRefPolicy.isDerivedIndexPath`), and both run the
// shared vectors in shared/contracts/vault-git-exclusions/cases.json.
//
// Entry forms (matched case-insensitively):
// - a name without a slash (`cache`) is a directory root at the vault root: itself and
//   everything under it;
// - a path with a slash (`settings/app-settings.json`) is an exact device-local file;
// - `**/<name>` (`**/.gitattributes`) is a name excluded at any depth: itself and anything
//   under it (SEC-6: libgit2 checkout honours a `.gitattributes` in any folder);
// - a filename glob with no slash (`*.local-backup`) matches that name at any depth.
//
// Case rule, shared by this matcher and the generated vault `.gitignore`: matching is
// case-insensitive. Git's `core.ignorecase` follows the volume and differs by platform, so
// each generated pattern spells both cases of every letter (`/[Ll][Oo][Gg][Ss]/`). A
// directory root is anchored at the vault root. `note/logs/` is not that directory.
import vaultGitExclusions from '../shared/vault-git-exclusions.json' with { type: 'json' }

const anyDepthExclusionPrefix = '**/'

export type VaultGitExclusionList = {
  directoryRoots: string[]
  exactFiles: string[]
  anyDepthNames: string[]
  filenameGlobs: string[]
}

export function parseVaultGitExclusions(entries: readonly string[]): VaultGitExclusionList {
  const list: VaultGitExclusionList = { directoryRoots: [], exactFiles: [], anyDepthNames: [], filenameGlobs: [] }
  for (const entry of entries) {
    if (entry.startsWith(anyDepthExclusionPrefix)) {
      const name = entry.slice(anyDepthExclusionPrefix.length)
      if (!name || name.includes('/') || name.includes('*')) throw new Error(`Vault git exclusion "${entry}": "**/" must be followed by one name.`)
      list.anyDepthNames.push(name)
    } else if (entry.includes('*')) {
      if (entry.includes('/') || entry.replaceAll('*', '') === '') throw new Error(`Vault git exclusion "${entry}": a filename glob is one name, with a literal part and no slash.`)
      list.filenameGlobs.push(entry)
    } else if (entry.includes('/')) {
      list.exactFiles.push(entry)
    } else {
      list.directoryRoots.push(entry)
    }
  }
  return list
}

export const vaultGitExclusionList = parseVaultGitExclusions(vaultGitExclusions)

const directoryRoots = new Set(vaultGitExclusionList.directoryRoots.map((entry) => entry.toLowerCase()))
const exactFiles = new Set(vaultGitExclusionList.exactFiles.map((entry) => entry.toLowerCase()))
const anyDepthNames = new Set(vaultGitExclusionList.anyDepthNames.map((entry) => entry.toLowerCase()))
const filenameGlobs = vaultGitExclusionList.filenameGlobs.map((entry) => entry.toLowerCase())

/** Both cases of each letter, so git matches either case when `core.ignorecase` is off. */
function caseInsensitiveGitignoreToken(text: string): string {
  let pattern = ''
  for (const char of text) {
    if (char === '*') {
      pattern += '*'
      continue
    }
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code > 0x7e || '[]?'.includes(char)) {
      throw new Error(`Vault git exclusion cannot encode ${JSON.stringify(char)}.`)
    }
    const upper = char.toUpperCase()
    const lower = char.toLowerCase()
    pattern += upper === lower ? char : `[${upper}${lower}]`
  }
  return pattern
}

/** One `.gitignore` line for one exclusion entry. Directory roots are anchored at the vault root. */
export function vaultGitignoreLine(entry: string): string {
  parseVaultGitExclusions([entry])
  if (entry.startsWith(anyDepthExclusionPrefix)) return caseInsensitiveGitignoreToken(entry.slice(anyDepthExclusionPrefix.length))
  if (entry.includes('*')) return caseInsensitiveGitignoreToken(entry)
  if (entry.includes('/')) return `/${entry.split('/').map(caseInsensitiveGitignoreToken).join('/')}`
  return `/${caseInsensitiveGitignoreToken(entry)}/`
}

/** The vault `.gitignore` lines, in exclusion-list order. The same bytes on every platform. */
export function vaultGitignoreLinesFromExclusions(entries: readonly string[]): string[] {
  return entries.map(vaultGitignoreLine)
}

const vaultGitignoreLines: readonly string[] = vaultGitignoreLinesFromExclusions(vaultGitExclusions)

export const vaultGitignoreContent = `${vaultGitignoreLines.join('\n')}\n`

export function filenameMatchesGlob(name: string, pattern: string): boolean {
  const target = name.toLowerCase()
  const pieces = pattern.toLowerCase().split('*')
  if (!target.startsWith(pieces[0] ?? '')) return false
  let index = pieces[0]?.length ?? 0
  if (pieces.length === 1) return index === target.length
  for (const piece of pieces.slice(1, -1)) {
    const found = target.indexOf(piece, index)
    if (found < 0) return false
    index = found + piece.length
  }
  const last = pieces[pieces.length - 1] ?? ''
  return target.endsWith(last) && target.length - last.length >= index
}

function segments(relativePath: string) {
  return relativePath.split(/[\\/]/u).filter(Boolean).map((segment) => segment.toLowerCase())
}

/** Whether a path (or anything under it) is a name the list excludes at any depth. */
export function hasAnyDepthExcludedName(relativePath: string): boolean {
  return segments(relativePath).some((segment) => anyDepthNames.has(segment))
}

/** Whether a path segment matches a filename glob from the list (`*.local-backup`). */
export function matchesExcludedFilenameGlob(relativePath: string): boolean {
  return segments(relativePath).some((segment) => filenameGlobs.some((pattern) => filenameMatchesGlob(segment, pattern)))
}

/** Whether a vault-relative path is under a directory root of the list. */
export function isUnderExcludedDirectoryRoot(relativePath: string): boolean {
  const first = segments(relativePath)[0]
  return first !== undefined && directoryRoots.has(first)
}

/** Whether the shared list keeps a vault-relative path out of git. */
export function isVaultGitExcludedPath(relativePath: string): boolean {
  if (exactFiles.has(segments(relativePath).join('/'))) return true
  return isUnderExcludedDirectoryRoot(relativePath) || hasAnyDepthExcludedName(relativePath) || matchesExcludedFilenameGlob(relativePath)
}
