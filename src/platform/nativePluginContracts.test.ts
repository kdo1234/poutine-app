// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import openFixture from '../../shared/contracts/paper-editor/request.open.json' with { type: 'json' }
import paperSavedFixture from '../../shared/contracts/paper-editor/event.paperSaved.json' with { type: 'json' }
import vaultFixtures from '../../shared/contracts/native/fixtures/PoutineVault.json' with { type: 'json' }
import pageFixtures from '../../shared/contracts/native/fixtures/PoutinePaperEditor.json' with { type: 'json' }
import {
  nativePluginContracts,
  type PoutinePaperEditorOpenPaperRequest,
  type PoutinePaperEditorPaperSavedEvent,
  type PoutineVaultReadFileRequest,
  type PoutineVaultVaultFilesChangedEvent,
} from './nativeContracts.generated'
import { at } from '../test/at';

// TS half of shared/contracts/native: the plugin interfaces the app calls are
// the generated ones, so a request/response/event that drifts from the schema
// is a tsc error, and the Swift side is scanned / round-tripped against the
// same schema (scripts/native-contracts.test.mjs, NativePluginContractsTests).

// Compile-time: fixtures satisfy the generated types.
const typed: {
  open: PoutinePaperEditorOpenPaperRequest
  saved: PoutinePaperEditorPaperSavedEvent
  readFile: PoutineVaultReadFileRequest
  vaultFilesChanged: PoutineVaultVaultFilesChangedEvent
} = {
  open: { ...openFixture.payload, mode: 'edit', layout: 'grid' },
  saved: paperSavedFixture.payload,
  readFile: at(vaultFixtures.methods.readFile.request, 0),
  vaultFilesChanged: {
    ...at(vaultFixtures.events.vaultFilesChanged, 0),
    changes: at(vaultFixtures.events.vaultFilesChanged, 0).changes.map((change) => ({ ...change, event: change.event === 'unlink' ? 'unlink' : 'change' })),
  },
}

// Compile-time: the paper's contract name is paperId. pageId is not a field.
// @ts-expect-error pageId is not in the open-paper request.
const pageIdOpen: PoutinePaperEditorOpenPaperRequest = { pageId: 'paper_1' }

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
  })
}

describe('generated native plugin contracts', () => {
  it('types the shared fixtures', () => {
    expect(typed.open.paperId).toBe(openFixture.payload.paperId)
    expect(pageIdOpen).toBeDefined()
    expect(pageFixtures.methods.openPaper.request[0]).toHaveProperty('paperId')
  })

  it('registers every native plugin with its generated contract interface', () => {
    const registrations = sourceFiles(join(process.cwd(), 'src'))
      .flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/registerPlugin<(\w+)>\('(Poutine\w+)'\)/g)])
      .map((match) => ({ iface: match[1], plugin: match[2] }))
    expect(registrations.length).toBeGreaterThan(0)
    for (const { iface, plugin } of registrations) {
      expect(Object.keys(nativePluginContracts)).toContain(plugin)
      expect(iface).toBe(`${plugin}PluginContract`)
    }
    expect(new Set(registrations.map((entry) => entry.plugin))).toEqual(new Set(Object.keys(nativePluginContracts)))
  })
})
