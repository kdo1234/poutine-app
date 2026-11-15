// A shared file has no line naming three or more kinds, and no identifier with a kind in it inside a bag. Master, E16.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { objectKinds } from '../domain/objectKindConfig'

const kindFamilyIdentifier = new RegExp(`\\b(?:${objectKinds.join('|')})[A-Z]\\w*\\b`, 'gu')

/** How many identifiers in `text` start with a kind name and a capital (`taskById`, `personRecords`). */
function perKindIdentifierCount(text: string): number {
  return (text.match(kindFamilyIdentifier) ?? []).length
}

const contextFiles = (prefix: string) => readdirSync('src/app/contexts')
  .filter((name) => name.startsWith(prefix) && !/\.test\./u.test(name))
  .map((name) => `src/app/contexts/${name}`)

/**
 * The shared composition files and the per-kind identifier count each has after E16. Stages F and G edit
 * these files and may lower a count; a count may not rise. Lower the cap with the fall.
 */
const caps: Record<string, number> = {
  'src/app/AppShellInner.tsx': 154,
  'src/app/AppShellChrome.tsx': 24,
  'src/app/appShellChromeProps.ts': 14,
  'src/app/makeAppShellComposites.ts': 131,
  'src/app/listPanelBodies.tsx': 132,
  'src/app/buildRecordOrchestrators.ts': 10,
  'src/app/makeRecordActions.ts': 0,
  'src/app/objectStateHelpers.ts': 23,
  'src/app/useAppShellForwardRefs.ts': 25,
  'src/app/useAppShellPanelOpeners.ts': 6,
  'src/app/workspacePanelDraft.ts': 22,
  'src/app/contexts/VaultRecordsContext.tsx': 35,
  'src/app/contexts/VaultRecordsContextTypes.ts': 24,
  'src/app/contexts/VaultDraftsContext.tsx': 0,
  'src/app/contexts/VaultDraftsContextHooks.ts': 0,
  'src/app/contexts/VaultDraftsContextTypes.ts': 3,
}

describe('shared files have no per-kind families (KIND-2)', () => {
  it("each shared file's per-kind identifier count stays at or under its cap", () => {
    const files = [...Object.keys(caps), ...contextFiles('VaultRecordsContext'), ...contextFiles('VaultDraftsContext')]
    const risen = [...new Set(files)].flatMap((file) => {
      const count = perKindIdentifierCount(readFileSync(file, 'utf8'))
      const cap = caps[file] ?? 0
      return count > cap ? [`${file}: ${count} per-kind identifiers, cap ${cap}. Use a hook, a kind fact or a Map.`] : []
    })
    expect(risen).toEqual([])
  })

  it('a planted family fails', () => {
    const planted = 'const taskZ = 1, noteZ = 1, personZ = 1, projectZ = 1, paperZ = 1'
    expect(perKindIdentifierCount(planted)).toBe(5)
    expect(perKindIdentifierCount('const byId = 1')).toBe(0)
  })
})
