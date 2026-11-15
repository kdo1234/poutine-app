// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { filesMatching, labelDraftWrites, nameResolutionApiPattern, referenceNameMatches, removedNameIdentityPattern, sourceFilesUnder } from './referenceIdentityScan'

// KIND-3 (docs/technical-guide.md#architecture-principles): an object is referred to by its
// id everywhere; a name is display only, searched only while the user is choosing.
//
// (b) Name/label → id resolution runs only at a choosing moment. Every file that calls a
//     resolution API is listed here with the choosing moment it serves; a new caller fails
//     until it is one (a picker pick needs none: the pick is the id).
// (c) No draft, session or rename code rewrites reference text: no draft write stores a
//     computed label, and the removed rename-rewrite and name-keyed APIs stay removed.
// (a) — the schema-driven value check — is src/domain/referenceIntegrity.test.ts, and the save
// boundary refusal is src/services/referenceIntegrityVault.test.ts.

const choosingModules: Record<string, string> = {
  'src/domain/personResolver.ts': 'the one person resolver (text → person: me, id, email, names, fuzzy; never a silent pick)',
  'src/app/personDirectory.ts': 'the person resolver over the read model (bounded SQL name matches), for the choosing modules below',
  'src/services/readModel/personResolution.ts': 'the person resolver run in the index owner for a native chooser (the iPad paper editor\'s handwritten or typed assignee, resolved once when it is written)',
  'src/app/referenceChoosing.ts': 'the choosing-moment module: a non-interactive chooser\'s text → one id, or unresolved',
  'src/app/kindHooks/person.ui.ts': 'the person kind\'s recordChooser hook: moved out of referenceChoosing.ts, which now reaches it by name (E16)',
  'src/app/contexts/ReferencesContext.tsx': 'binds the choosing-moment resolvers to the reader for panels (dictation)',
  'src/app/contexts/ReferencesContextTypes.ts': 'the References Api type (CH15): the choosing-moment resolver signatures are declared here',
  'src/app/makeAppShellComposites.ts': 'binds the person resolver for people-field dictation',
  'src/app/peopleArrayActions.ts': 'people-field dictation: a dictated name is a choosing moment',
  'src/components/useObjectFieldRenderers.tsx': 'reference-field dictation: a dictated name is a choosing moment',
  'src/app/AppShellInner.tsx': 'passes the dictation chooser to the field renderers',
  'src/app/slashReferenceResolver.ts': 'slash commands: the command\'s text is resolved once, when it runs',
  'src/app/readModelGlobalSearchRows.ts': 'natural-language search: the person a query phrase names (exact only), at search time',
  'src/domain/trackerMirror/mirrorPorts.ts': 'the tracker mirror: a tracker user resolves to a person by email when it syncs',
  'src/app/trackerMirrorPorts.ts': 'the tracker mirror: a tracker team resolves to the one team with its exact title when it syncs',
}

/** Hand-rolled `rows.find((row) => row.title === name)` matches allowed outside the choosing
 *  modules: each compares names on another system's own data, never Poutine reference rows. */
const reviewedNameMatches: Record<string, string> = {
  'src/services/trackerMirror/asanaConnector.ts': 'matches the Asana custom field\'s own enum options (tracker data) to the tracker team\'s name',
  'src/test/mockTracker/mockAsanaServer.ts': 'the mock Asana server answers its own enum options by name',
}

describe('KIND-3 reference identity guard', () => {
  // The scan's own patterns name the APIs it looks for.
  const files = [...sourceFilesUnder('src'), ...sourceFilesUnder('electron')].filter((file) => file !== 'src/tests/referenceIdentityScan.ts')

  it('finds name → id resolution only in the choosing modules (b)', () => {
    expect(filesMatching(files, nameResolutionApiPattern)).toEqual(Object.keys(choosingModules).sort())
  })

  it('detects a planted resolution call (mutation check of the pattern)', () => {
    expect(nameResolutionApiPattern.test('const id = resolvePersonReference(text, deps).id')).toBe(true)
    expect(nameResolutionApiPattern.test('searches.idsForText(kind, value)')).toBe(true)
    expect(nameResolutionApiPattern.test('const label = personReferenceLabel(id)')).toBe(false)
  })

  it('finds hand-rolled name matches over reference rows only in the choosing modules (b, READ-1)', () => {
    const hits = files.flatMap((file) => referenceNameMatches(file, readFileSync(file, 'utf8')))
    const outside = [...new Set(hits.map((hit) => hit.file))].filter((file) => !choosingModules[file]).sort()
    expect(outside).toEqual(Object.keys(reviewedNameMatches).sort())
  })

  it('detects planted hand-rolled name matches (mutation check of the scan)', () => {
    const planted = [
      "const row = deps.teamRows().find((candidate) => candidate.title.trim().toLowerCase() === name)",
      "const ids = references.filter((reference) => sameTitle(reference.title, text)).map((reference) => reference.id)",
      "const person = personOptions.find((option) => option.label === typed)",
      "const row = rows.find((row) => row.id === id)",
      "const open = tasks.find((task) => task.name === name)",
    ].join('\n')
    expect(referenceNameMatches('src/planted.ts', planted).map((hit) => hit.line)).toEqual([1, 2, 3])
  })

  it('keeps the removed name-identity and rename-rewrite APIs removed (b, c)', () => {
    const files = [...sourceFilesUnder('src'), ...sourceFilesUnder('electron'), ...sourceFilesUnder('scripts')]
      .filter((file) => file !== 'src/tests/referenceIdentityScan.ts')
    expect(filesMatching(files, removedNameIdentityPattern)).toEqual([])
  })

  it('no label falls back to the id', () => {
    expect(filesMatching(files, /label(For|ForId)\([^)]*\)\s*\|\|\s*\w*[iI]d\b/u)).toEqual([])
  })

  it('finds no draft write that stores a computed label (c)', () => {
    const writes = files.flatMap((file) => labelDraftWrites(file, readFileSync(file, 'utf8')))
    expect(writes).toEqual([])
  })

  it('detects planted label draft writes (mutation check of the scan)', () => {
    const planted = [
      "patchDraft(note.id, 'project', projects.labelFor(note.projectId ?? ''))",
      "ctx.patchDrafts(key, { owner: deps.personReferenceLabel(ownerId), parent: '' })",
      "setObjectFieldDrafts((current) => ({ ...current, [key]: { parent: references.forKind('project').labelFor(id) } }))",
      "patchDraft(note.id, 'project', projectId)",
      "patchDraft(note.id, 'task', taskId || args.task)",
    ].join('\n')
    expect(labelDraftWrites('src/planted.ts', planted).map((hit) => [hit.line, hit.producer])).toEqual([
      [1, 'labelFor'], [2, 'personReferenceLabel'], [3, 'labelFor'],
    ])
  })
})
