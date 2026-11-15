// The Apple team id this checkout signs with. No team id is ever committed: it lives in the git-ignored
// ios/App/Signing.local.xcconfig (copy ios/App/Signing.local.xcconfig.example), which Xcode reads through
// ios/App/Signing.xcconfig and the Mac signing scripts read here. POUTINE_APPLE_TEAM_ID overrides the file.
// `committedTeamIdHits` is the check that keeps a team id out of every tracked file (scripts/check-public-export.mjs).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const signingLocalXcconfigRel = 'ios/App/Signing.local.xcconfig'
/** The stand-in the committed example, the docs and the tests use: ten characters, as a real team id. */
export const teamIdPlaceholder = 'YOURTEAMID'
/** Xcode's team prefix variable (`<team>.`), the only way a committed file names a team-prefixed id. */
export const teamPrefixVariable = '$(TeamIdentifierPrefix)'
export const teamIdFix = `move it to ${signingLocalXcconfigRel} (copy ${signingLocalXcconfigRel}.example) and write ${teamPrefixVariable} where an id is team-prefixed`

const teamIdShape = /^[A-Z0-9]{10}$/u

/** The DEVELOPMENT_TEAM an xcconfig sets, or null when it sets none or only the placeholder. */
export function teamIdFromXcconfig(text) {
  const id = /^[ \t]*DEVELOPMENT_TEAM[ \t]*=[ \t]*([A-Z0-9]+)[ \t]*;?[ \t]*$/mu.exec(text)?.[1] ?? null
  return id && id !== teamIdPlaceholder && teamIdShape.test(id) ? id : null
}

/** This checkout's team id: POUTINE_APPLE_TEAM_ID, else ios/App/Signing.local.xcconfig, else null. */
export function readAppleTeam(root, env = process.env) {
  const fromEnv = String(env.POUTINE_APPLE_TEAM_ID ?? '').trim()
  if (fromEnv) {
    if (!teamIdShape.test(fromEnv) || fromEnv === teamIdPlaceholder) throw new Error('POUTINE_APPLE_TEAM_ID must be your ten-character Apple team id')
    return fromEnv
  }
  const path = join(root, signingLocalXcconfigRel)
  return existsSync(path) ? teamIdFromXcconfig(readFileSync(path, 'utf8')) : null
}

/** `text` with Xcode's team prefix variable filled in, as Xcode does when it signs. */
export function expandTeamPrefix(text, team) {
  return text.replaceAll(teamPrefixVariable, `${team}.`)
}

const teamSetting = /\b(?:DEVELOPMENT_TEAM|DevelopmentTeam)[ \t]*=[ \t]*"?([A-Z0-9]{10})\b/gu
const teamPrefixedId = /(?<![\w$(.-])([A-Z0-9]{10})\.(?:com|app|group|io|org|net)\.[a-z]/gu

/**
 * What in one tracked file's line names an Apple team id: a `DEVELOPMENT_TEAM` (or pbxproj `DevelopmentTeam`) set to
 * an id, a team-prefixed identifier (`<id>.com.…`, the app group and keychain shape), or one of `knownIds` (this
 * checkout's own team) anywhere. The placeholder never counts. The id itself is never returned.
 */
export function committedTeamIdHits(line, knownIds = []) {
  const real = (id) => id !== teamIdPlaceholder
  const hits = []
  if ([...line.matchAll(teamSetting)].some((m) => real(m[1]))) hits.push('DEVELOPMENT_TEAM is set to a team id')
  if ([...line.matchAll(teamPrefixedId)].some((m) => real(m[1]))) hits.push('a team-prefixed identifier names a team id')
  if (knownIds.some((id) => line.includes(id))) hits.push("this checkout's Apple team id")
  return hits
}
