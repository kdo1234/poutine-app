#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// scripts/check-public-export.mjs [--export <dir>]: what the public export must not hold.
//   - The owner's initial used as a name (the initial followed by a date, an apostrophe-s or a verb of deciding): in every file the
//     export keeps. Vendored code and the course packs (K is a matrix size there) are not read.
//   - The owner's home path (the apps folder or the home folder). The run and slot folder names are public.
//   - An Apple team id (scripts/lib/signingTeam.mjs committedTeamIdHits): a DEVELOPMENT_TEAM set to an id, a team-prefixed
//     identifier, or the source checkout's own team (its ios/App/Signing.local.xcconfig or POUTINE_APPLE_TEAM_ID;
//     `--source <repo>`, default this repo) anywhere, in this repo's tracked files as in an export. No team id is
//     committed, so this is the commit gate's guard (the fail-fast stage) and the export's backstop. The id is never printed.
// config/public-export.json lists the excluded paths. Files listed in `pending` are named as a warning, not a
// failure: they are the owner's to patch by hand (the commit hook says runs never edit it).
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { committedTeamIdHits, readAppleTeam, teamIdFix } from './lib/signingTeam.mjs'
import { gitBin } from './lib/gitBin.mjs'

const verbs = 'said|asked|wants?|decided|ruled|approved?|approves|confirms|types|hands|says|answered|agreed|chose|prefers|requested|installs|runs|creates|uploads|went|left|ruling|swaps'
/** The owner's initial in a sentence about a person, not a variable named K. */
export const ownerInitial = new RegExp(
  `\\bK(?:[ ,]*\\(?20\\d\\d-\\d\\d|['’]s\\b| (?:${verbs})\\b)|\\b(?:[Aa]sk|[Tt]ell|told|[Dd]ecisions for|Dropped by|agreed with) K\\b|\\bfor\\s+K\\s+to\\b|\\bfor\\s+K\\.`,
  'u',
)
/** The owner's home path: the apps folder or the home folder. Built so this file does not contain those strings. */
export const runLayout = new RegExp(
  [
    String.raw`\b${['My', 'Apps'].join('')}\b`,
    `${['/Users', 'k'].join('/')}(?:/|\\b)`,
  ].join('|'),
  'u',
)
export const unread = /^(package-lock\.json|packs\/|src\/learn\/(pack|viz)\/|swift\/PoutineIndexCore\/Sources\/CSQLite\/|swift\/PoutineGitCore\/Sources\/Clibgit2\/deps\/)/u

const covers = (list, file) => list.some((x) => file === x || file.startsWith(`${x}/`))

function* walk(root, dir = root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(root, path)
    else yield relative(root, path).split(sep).join('/')
  }
}

/** Problem lines (`file:line: what`) for the files under `root` that the export keeps. */
export function publicExportProblems(root, { excludes, pending = [] }, { exported = false, files, teamIds = [] } = {}) {
  const list = files ?? (exported ? [...walk(root)] : execFileSync(gitBin, ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean))
  const problems = []
  const warnings = []
  for (const file of list) {
    if (covers(excludes, file) || unread.test(file)) continue
    const stat = statSync(join(root, file), { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > 4e6) continue
    const text = readFileSync(join(root, file), 'utf8')
    if (text.includes('\0')) continue
    splitLines(text).forEach((line, index) => {
      const where = `${file}:${index + 1}`
      if (ownerInitial.test(line)) (covers(pending, file) ? warnings : problems).push(`${where}: the owner's initial used as a name`)
      if (runLayout.test(line)) (covers(pending, file) ? warnings : problems).push(`${where}: the owner's home path`)
      for (const what of committedTeamIdHits(line, teamIds)) problems.push(`${where}: ${what}: ${teamIdFix}`)
    })
  }
  return { problems, warnings }
}

if (import.meta.main) {
  const flag = process.argv.indexOf('--export')
  const exported = flag > 0
  const root = exported ? resolve(process.argv[flag + 1] ?? '') : join(dirname(fileURLToPath(import.meta.url)), '..')
  const config = JSON.parse(readFileSync(join(root, 'config/public-export.json'), 'utf8'))
  const sourceFlag = process.argv.indexOf('--source')
  const source = sourceFlag > 0 ? resolve(process.argv[sourceFlag + 1] ?? '') : join(dirname(fileURLToPath(import.meta.url)), '..')
  const teamIds = [readAppleTeam(source)].filter(Boolean)
  const { problems, warnings } = publicExportProblems(root, config, { exported, teamIds })
  for (const line of warnings) console.warn(`pending (the owner patches it by hand): ${line}`)
  if (problems.length) {
    console.error(`public-export check: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`public-export check: ${exported ? 'the export' : 'the tip'} names no owner initial, home path or Apple team id.`)
}
