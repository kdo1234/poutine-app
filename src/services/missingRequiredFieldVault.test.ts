import { describe, expect, it, vi } from 'vitest'
import { vaultReadErrorNotice } from '../domain/appNotices'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import type { WorkspaceObject } from '../domain/types'
import { createTestVault, seededNote } from '../test/testVaultFactory'
import { createObjectRepository } from './objectRepository'
import { validateObjectFiles } from './readModel/objectFileValidation'
import { loadFullVaultForReindex, saveWorkspaceObject } from './vault'
import { saveObjectThroughBoundary } from './vaultSaveBoundary'

// a file with no value for a required field is refused visibly, naming the file, on
// every path, and other files carry on. These tests run the real reader and save on a temp vault.

const team = (id: string, name: string) => createBlankObjectRecord('team', { id, name })
const teamText = (id: string, name: string) => serializeWorkspaceObject('team', team(id, name), { preserveUnknownFrom: null })
const teamWithoutName = (id: string) => teamText(id, 'Gone').replace(/^name = .*\n/mu, '')

describe('load, save and the delete check on a file missing a required field', () => {
  function vaultWithRefusedTeam() {
    const vault = createTestVault({ objects: [{ kind: 'team', object: team('team_good', 'Good') as WorkspaceObject }, { kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan' }) }] })
    vault.installElectronApi()
    const text = teamWithoutName('team_bad')
    vault.writeFile('team/team_bad.md', text)
    return { vault, text }
  }

  it('a vault load keeps every other object and reports this file by path', async () => {
    const { vault } = vaultWithRefusedTeam()
    const loaded = await loadFullVaultForReindex(vault.root)
    expect(loaded.objects.map((object) => object.id)).toEqual(expect.arrayContaining(['team_good', 'note_abcd1234']))
    expect(loaded.objects.map((object) => object.id)).not.toContain('team_bad')
    const error = loaded.errors.find((entry) => entry.path.endsWith('team/team_bad.md'))
    expect(error?.message).toContain('name')
  })

  it('the person sees a notice naming the file and the field, with a way to open it', () => {
    const { vault } = vaultWithRefusedTeam()
    const notice = vaultReadErrorNotice(vault.root, 'team/team_bad.md', plainErrorCause('This team file has no value for its required field name.'))
    expect(notice.title).toBe('Couldn\'t read team_bad.md')
    expect(notice.message).toContain('team/team_bad.md')
    expect(notice.message).toContain('This team file has no value for its required field name.')
    expect(notice.action).toMatchObject({ kind: 'show-raw-file', label: 'Open Raw File' })
  })

  it('opening the object is an error that keeps the panel from saving', async () => {
    const { vault } = vaultWithRefusedTeam()
    await expect(createObjectRepository(vault.root).getObjectResult('team', 'team_bad')).resolves.toMatchObject({ status: 'error', cause: 'parse', error: expect.stringContaining('name') as unknown })
  })

  it('a save with no base never overwrites the file: it stays as it was and the in-app copy goes to the inbox', async () => {
    const { vault, text } = vaultWithRefusedTeam()
    await expect(saveWorkspaceObject(vault.root, 'team', team('team_bad', 'Typed in the app'))).rejects.toThrow(/not overwrit/u)
    expect(vault.readFile('team/team_bad.md')).toBe(text)
    const inbox = JSON.parse(vault.readFile('.poutine/sync/conflict-inbox.json')) as Array<{ conflictCopyPath: string }>
    const record = JSON.parse(vault.readFile(String(inbox[0]?.conflictCopyPath))) as { path: string; localValue: string; remoteValue: string }
    expect(record).toMatchObject({ path: 'team/team_bad.md', localValue: text })
    expect(record.remoteValue).toContain('Typed in the app')
  })

  it('a patch over disk (a pin, a review) is refused and writes nothing', async () => {
    const { vault, text } = vaultWithRefusedTeam()
    const fromDisk = vi.fn((disk: WorkspaceObject | null) => disk)
    await expect(saveObjectThroughBoundary(vault.root, 'team', team('team_bad', 'x'), { fromDisk })).rejects.toThrow(/name/u)
    expect(fromDisk).not.toHaveBeenCalled()
    expect(vault.readFile('team/team_bad.md')).toBe(text)
  })

  it('the validity check lists it, naming the path', () => {
    const findings = validateObjectFiles({
      list: () => ['/vault/team/team_bad.md', '/vault/team/team_good.md'],
      read: (path) => ({ text: path.endsWith('team_bad.md') ? teamWithoutName('team_bad') : teamText('team_good', 'Good') }),
    }, '/vault', ['team'])
    expect(findings.map((finding) => finding.path)).toEqual(['team/team_bad.md'])
    expect(findings[0]?.message).toContain('name')
  })
})
