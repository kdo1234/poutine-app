import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs'
import { committedTeamIdHits, expandTeamPrefix, readAppleTeam, signingLocalXcconfigRel, teamIdFromXcconfig, teamIdPlaceholder } from './signingTeam.mjs'

const temp = useTempDirs('signing-team-')
// Built so this file names no team id the check would refuse.
const team = ['ABCDE', '12345'].join('')

describe('the Apple team id owner', () => {
  it('reads the team from the local xcconfig, never the placeholder, and lets POUTINE_APPLE_TEAM_ID override it', () => {
    const root = temp.make()
    expect(readAppleTeam(root, {})).toBeNull()
    mkdirSync(join(root, 'ios/App'), { recursive: true })
    writeFileSync(join(root, signingLocalXcconfigRel), `// mine\nDEVELOPMENT_TEAM = ${team}\n`)
    expect(readAppleTeam(root, {})).toBe(team)
    expect(readAppleTeam(root, { POUTINE_APPLE_TEAM_ID: 'ZYXWV98765' })).toBe('ZYXWV98765')
    expect(() => readAppleTeam(root, { POUTINE_APPLE_TEAM_ID: 'short' })).toThrow(/ten-character/u)
    expect(teamIdFromXcconfig(`DEVELOPMENT_TEAM = ${teamIdPlaceholder}\n`)).toBeNull()
    expect(teamIdFromXcconfig('// DEVELOPMENT_TEAM = nothing\n')).toBeNull()
  })

  it('fills the team prefix variable as Xcode does', () => {
    expect(expandTeamPrefix('<string>$(TeamIdentifierPrefix)com.x.share</string>', team)).toBe(`<string>${team}.com.x.share</string>`)
  })

  it.each([
    [`\t\tDEVELOPMENT_TEAM = ${team};`, ['DEVELOPMENT_TEAM is set to a team id']],
    [`DevelopmentTeam = "${team}";`, ['DEVELOPMENT_TEAM is set to a team id']],
    [`<string>${team}.com.poutine.desktop.share</string>`, ['a team-prefixed identifier names a team id']],
    [`const id = '${team}.app.poutine.x'`, ['a team-prefixed identifier names a team id']],
    [`DEVELOPMENT_TEAM = ${teamIdPlaceholder}`, []],
    [`${teamIdPlaceholder}.com.poutine.desktop.share`, []],
    ['$(TeamIdentifierPrefix)com.poutine.desktop.share', []],
    ['DEVELOPMENT_TEAM = "";', []],
    ['see README.md or com.apple.security.application-groups', []],
  ])('%s', (line, hits) => {
    expect(committedTeamIdHits(line)).toEqual(hits)
  })

  it("finds this checkout's own team id anywhere in a line", () => {
    expect(committedTeamIdHits(`the team is ${team} here`, [team])).toEqual(["this checkout's Apple team id"])
    expect(committedTeamIdHits('nothing here', [team])).toEqual([])
  })
})
