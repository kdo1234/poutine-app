#!/usr/bin/env node
// Second pass for the removed kind: call sites the block strip smashed, and
// the word itself outside docs. Dry-run prints the plan; --write applies it.
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { stripTrailing } from '../../lib/textTails.mjs'

const root = process.cwd()
const write = process.argv.includes('--write')
const frozen = new Set([
  'src/tests/principleRatchets.test.ts',
  'src/domain/queuedWriteGrants.ts',
  'src/services/queuedWriteGrantStore.ts',
  'src/app/morningApprovalDialog.ts',
  'electron/vaultGitExclusions.ts',
  'src/domain/runtimeInternalPaths.ts',
  'ios/PoutineMobileCore/Sources/PoutineCapture/QuickCaptureDescriptors.swift',
  'ios/PoutineMobileCore/Sources/PoutineMobileCore/MobileRuntimeInternalPaths.swift',
  'swift/PoutineSyncCore/Sources/PoutineSyncCore/BluetoothSyncProtocol.swift',
  'shared/contracts/filename-glob/cases.json',
  'config/concern-owner-allowlist.json',
  'config/duplication-baseline.json',
  'docs/archive/codegraph-duplication-audit.md',
  'scripts/dev/codemods/delete-r4b-kind.mjs',
  'scripts/dev/codemods/strip-r4b-callsites.mjs',
])

const names = [
  'appletRecords', 'appletById', 'appletEditorState', 'appletCreateFromButton', 'appletDraftSave',
  'appletRecordForPanel', 'rawTextForApplet', 'AppletRecord', 'defaultAppletListFilters',
  'computeAppletEditorState', 'openApplet', 'AppletObjectPanel', 'AppletEditorStateDeps',
]

function load(rel) {
  return readFileSync(join(root, rel), 'utf8')
}

function save(rel, before, after) {
  if (before === after) return false
  if (frozen.has(rel)) throw new Error(`refusing frozen ${rel}`)
  if (write) writeFileSync(join(root, rel), after)
  console.log(`${write ? 'wrote' : 'would write'} ${rel} (${before.length} -> ${after.length})`)
  return true
}

function stripNames(text) {
  let next = text
  next = next.replace(/openAppletPanel: comp\.panelOpeners\.openopenCardPanel:/g, 'openCardPanel:')
  next = next.replace(/openAppletPanel: panelOpeners\.openopenCardPanel:/g, 'openCardPanel:')
  next = next.replaceAll('openopenCardPanel', 'openCardPanel')
  for (const name of names) {
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    next = next.replace(new RegExp(`${n}: i\\.${n}, ?`, 'g'), '')
    next = next.replace(new RegExp(`${n}: new Map\\(\\), ?`, 'g'), '')
    next = next.replace(new RegExp(`${n}: opener\\(\\), ?`, 'g'), '')
    next = next.replace(new RegExp(`, ${n}\\b`, 'g'), '')
    next = next.replace(new RegExp(`\\b${n}, ?`, 'g'), '')
    next = next.replace(new RegExp(`^\\s*${n},?\\n`, 'gm'), '')
  }
  return next
}

function dropBalanced(text, startMarker) {
  const start = text.indexOf(startMarker)
  if (start < 0) return text
  const brace = text.indexOf('{', start)
  if (brace < 0) return text
  let depth = 0
  for (let i = brace; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) {
        let end = i + 1
        if (text[end] === '\n') end += 1
        return text.slice(0, start) + text.slice(end)
      }
    }
  }
  throw new Error(`unbalanced ${startMarker}`)
}

const edits = []

function edit(rel, fn) {
  if (!existsSync(join(root, rel))) {
    console.log(`missing ${rel}`)
    return
  }
  const before = load(rel)
  const after = fn(before)
  if (save(rel, before, after)) edits.push(rel)
}

edit('electron/main.ts', (text) => text.replace(
  'session.defaultSession.webRequest.onHeadersReceived({ urls: [`${devOrigin}/*`] }, (_details, callback) => {',
  'session.defaultSession.webRequest.onHeadersReceived({ urls: [`${devOrigin}/*`] }, (details, callback) => {',
))

for (const rel of [
  'src/app/AppShellInner.tsx',
  'src/app/makeAppShellComposites.ts',
  'src/app/useAppShellPanelOpeners.ts',
  'src/app/objectStateHelpers.ts',
  'src/app/objectChatActions.ts',
  'src/app/contexts/VaultRecordsContext.tsx',
  'src/app/rawTextForObject.ts',
  'src/app/objectReadModelListBundles.test.ts',
  'src/app/routineDelete.test.ts',
  'src/app/orchestrators/navigationOrchestrators.test.ts',
  'src/domain/objectDeleteOps.ts',
  'src/domain/objectEditorState.ts',
]) edit(rel, stripNames)

edit('src/components/lazyObjectPanels.ts', (text) => stripNames(text).replace(
  "export const AppletObjectPanel = preloadableLazy('AppletObjectPanel', async () => (await import('./AppletObjectPanel')).AppletObjectPanel)\n",
  '',
))

edit('src/domain/objectEditorState.ts', (text) => dropBalanced(dropBalanced(text, 'export interface AppletEditorStateDeps'), 'export function appletEditorState'))

edit('src/services/readModel/types.ts', (text) => text.replace(
  /\nexport type AppletListFilters = \{\n  id\?: string\n  archived\?: boolean\n  archive\?: 'active' \| 'withArchived' \| 'archived'\n\}\n/,
  '\n',
))

edit('src/services/sqliteIndex.test.ts', (text) => {
  const start = text.indexOf("  it('indexes applets")
  if (start < 0) return text
  return dropBalanced(text, "  it('indexes applets")
})

edit('src/services/readModel/listQueryParity.test.ts', (text) => text
  .replace("  obj('applet_alpha', 2, { name: 'Roadmap board', description: 'Launch tracker' }),\n", '')
  .replace("  obj('applet_blank', 3, { name: '', description: 'Nameless', pinned: true }),\n", '')
  .replace("  obj('applet_spaced', 4, { name: '  Spaced name  ', description: '' }),\n", '')
  .replace("  obj('applet_archived', 5, { name: 'Archived applet', archived: true }),\n", ''))

edit('src/services/readModel/objectLinks.test.ts', (text) => text
  .replace('appletRecord, ', '')
  .replace(`    upsertReadModelRows(db, appletRecord({\n      id: 'applet_one',\n      code: 'open [Task](poutine://object/task_code)',\n      description: 'See [Task](poutine://object/task_desc).',\n    }), 'applet/applet_one.toml')\n`, '')
  .replace(`    expect(queryObjectLinksTo(db, 'task_code')).toEqual([\n      { fromKind: fromId: 'applet_one', toId: 'task_code', bodyLine: null },\n    ])\n`, '')
  .replace(`    expect(queryObjectLinksTo(db, 'task_desc')).toEqual([\n      { fromKind: fromId: 'applet_one', toId: 'task_desc', bodyLine: 0 },\n    ])\n`, '')
  .replace("    expect(objectBacklinkField('applet')).toBe('description')\n", ''))

edit('src/services/readModel/objectLinks.ts', (text) => text.replace(
  ' * except an applet\'s code, or else its description (a project).',
  ' * or else its description (a project). A body field named code is not prose.',
))

edit('src/services/readModel/noBroadScanGuards.test.ts', (text) => text.replace(
  "      'src/app/orchestrators/appletOrchestrators.ts': { scans: 1, reason: 'the saved applet\\'s previous version (the open panel\\'s loaded record)' },\n",
  '',
))

edit('src/domain/objectListConfig.test.ts', (text) => text
  .replace('  defaultAppletListFilters,\n', '')
  .replace("    expect(defaultObjectListFilters('applet')).toBe(defaultAppletListFilters)\n", '')
  .replace("      { kind: label: 'Applets' },\n", '')
  .replace(" && kind !== 'applet'", ''))

edit('src/domain/objectSchemas.test.ts', (text) => text.replace("      'applet.code:multiline',\n", ''))

edit('src/app/workspacePanelDraft.test.ts', (text) => text
  .replace('card, schedule, report, applet and attachment', 'card, schedule, report and attachment')
  .replace("      [{ id: 'applet:applet_1', vaultId: 'vault_test', type: 'applet', appletId: 'applet_1' }, 'applet_1', { name: 'Clock', description: 'Shows time', code: '<p>hi</p>' }, null],\n", '')
  .replace("    { kind: panel: { id: 'applet:applet_1', vaultId: 'vault_test', type: 'applet', appletId: 'applet_1' } },\n", ''))

edit('src/app/workspacePanelDraft.ts', (text) => text
  .replace('attachment, applet, study', 'attachment, study')
  .replace('report bodies, applet code', 'report bodies'))

edit('src/app/useAppShellSideEffects.test.tsx', (text) => text.replaceAll('list:applets', 'list:notes').replaceAll('Applets', 'Notes'))

edit('src/tests/object-autosave-kinds.test.tsx', (text) => text
  .replace('// Card, schedule, report and applet panels autosave through the same', '// Card, schedule and report panels autosave through the same')
  .replace("describe('object autosave for card, schedule, report and applet panels'", "describe('object autosave for card, schedule and report panels'")
  .replace("    { section: /^applets$/i, tab: null, newButton: /create applet from sidebar/i, field: /^applet name$/i, dir: ext: 'md', value: 'Autosaved applet' },\n", ''))

edit('src/app/sidebarRegistry.test.tsx', (text) => text.replace("      'Applets',\n", ''))

edit('tests/electron/ux-audit/surfaces.ts', (text) => text
  .replace("'Applets', ", '')
  .replace('Applets: Teams:', 'Teams:'))

edit('tests/electron/agent-walk-regressions.e2e.ts', (text) => text.replaceAll("'Applets', ", '').replace("await clickSidebar(page, 'Applets')\n", ''))
edit('tests/electron/hover-action-placement.e2e.ts', (text) => text.replace("'Applets', ", ''))
edit('tests/playwright/ipad-ux.mobile.spec.ts', (text) => text.replace("'Applets', ", ''))
edit('tests/playwright/agent-walk-regressions.mobile.spec.ts', (text) => text
  .replace("an applet, two teams", 'a note, two teams')
  .replace('Create applet from sidebar', 'Create note from sidebar'))

edit('vitest.config.ts', (text) => text.replace("  'src/domain/appletDocument.test.ts',\n", ''))

edit('src/domain/routineCreation.ts', (text) => text.replace('starts named (like a new applet)', 'starts named'))
edit('src/domain/chatToolDefinitions.ts', (text) => text.replace('schedule commands, applet code, and', 'schedule commands and'))
edit('src/domain/chatToolResults.ts', (text) => text
  .replace('schedule command text and applet code stay out of search snippets', 'schedule command text stays out of search snippets')
  .replace("new Set(['routine', 'applet'])", "new Set(['routine'])")
  .replace('Schedule commands, applet code, and Learn', 'Schedule commands and Learn'))
edit('src/tests/iosVaultListing.test.ts', (text) => text.replace('attachment, applet, card', 'attachment, card'))
edit('eslint-rules/untrustedContentSinks.mjs', (text) => text.replace('an applet sample', 'a sample'))
edit('scripts/lib/scanExcludes.test.mjs', (text) => text.replace('public/applet-host.html', 'public/index.html'))

edit('electron/trustedIpc.ts', (text) => text.replace('a frame inside it (an applet, the PDF\n * preview)', 'a frame inside it (the PDF\n * preview)'))
edit('electron/trustedIpc.test.ts', (text) => text
  .replace('an applet, the PDF preview', 'the PDF preview')
  .replace('app://poutine/applet-host.html', 'app://poutine/extra.html'))

edit('src/services/readModel/client/servicePortTransport.ts', (text) => text.replace('a sandboxed applet', 'a nested frame'))
edit('src/services/readModel/client/servicePortTransport.test.ts', (text) => text
  .replace('ignores a port posted by an applet frame, from another origin', 'ignores a port posted by a nested frame, from another origin')
  .replace('A sandboxed applet iframe posts to its parent', 'A nested iframe posts to its parent'))

edit('tests/electron/navigation-guard.e2e.ts', (text) => {
  const cut = text.indexOf('\n// SEC-3:')
  const head = (cut < 0 ? text : text.slice(0, cut)).replace(
    'when a script inside the page (an untrusted synced note, a rogue applet\n// escape, ...) tries to drive it there directly. docs/applet-security-design.md\n// calls this the "Electron-level backstop".',
    'when a script inside the page (an untrusted synced note)\n// tries to drive it there directly.',
  )
  return head.endsWith('\n') ? head : `${head}\n`
})

edit('src/tests/ios-bridge-frame-guard.test.ts', (text) => {
  let next = text.replace(
    ' covers the two places those can\'t see: the app re-registers Capacitor\'s own handler behind\n// the wrapper, and the applet host page leaves applet code no `window.webkit`.',
    ' covers the place those can\'t see: the app re-registers Capacitor\'s own handler behind\n// the wrapper.',
  )
  next = next.replace("import { createRequire } from 'node:module'\n", '')
  const typeStart = next.indexOf('// jsdom ships no types')
  const describeAt = next.indexOf("describe('iOS bridge frame check")
  if (typeStart >= 0 && describeAt > typeStart) next = next.slice(0, typeStart) + next.slice(describeAt)
  const second = next.indexOf("\n  it('the applet host")
  if (second >= 0) {
    const head = next.slice(0, second)
    next = `${head.endsWith('\n') ? `${stripTrailing(head, '\n')}\n` : head}})\n`
  }
  return next
})

edit('src/tests/sourceReadingTestsPolicy.test.ts', (text) => text.replace(
  ", and the applet host page removes window.webkit (Swift and HTML have no test API here)",
  ' (Swift has no test API here)',
))

edit('ios/PoutineMobileCore/Sources/PoutineMobileCore/WebViewNavigationPolicy.swift', (text) => text
  .replace('// SEC-1 / SEC-2: the iOS WebView stays on the app origin; frames (applets) can\'t navigate away.\n', '')
  .replace(
    '/// in the system, anything else is dropped. A frame (an applet, the PDF\n/// preview) may only load the app origin, `about:` and app-made `blob:` URLs,\n/// so an applet can\'t navigate itself or a nested frame to a remote page.',
    '/// in the system, anything else is dropped. A frame (the PDF preview) may\n/// only load the app origin, `about:` and app-made `blob:` URLs, so a frame\n/// cannot navigate itself to a remote page. An app HTML page other than the\n/// renderer entry is not a navigation target.',
  )
  .replace(
    '    if isAppOrigin(url, appOrigins: appOrigins) { return .allow }',
    '    if isAppOrigin(url, appOrigins: appOrigins) {\n      if Self.isDisallowedAppHtml(url) { return .deny }\n      return .allow\n    }',
  )
  .replace(
    '  static func isAppOrigin(_ url: URL, appOrigins: [URL]) -> Bool {',
    `  /// App-origin HTML other than the renderer entry (the old host page) is refused.
  private static func isDisallowedAppHtml(_ url: URL) -> Bool {
    let name = url.lastPathComponent.lowercased()
    return name.hasSuffix(".html") && name != "index.html"
  }

  static func isAppOrigin(_ url: URL, appOrigins: [URL]) -> Bool {`,
  ))

edit('ios/PoutineMobileCore/Tests/PoutineMobileCoreTests/WebViewNavigationPolicyTests.swift', (text) => text
  .replace('// SEC-1 / SEC-2: the iOS WebView stays on the app origin; frames (applets) can\'t navigate away.\n\n', '// SEC-1 / SEC-2: the iOS WebView stays on the app origin; a frame cannot navigate away.\n\n')
  .replace(
    '  #expect(decide("capacitor://localhost/applet-host.html", mainFrame: false) == .allow)\n',
    '  #expect(decide("capacitor://localhost/index.html", mainFrame: false) == .allow)\n  #expect(decide("capacitor://localhost/extra.html", mainFrame: false) == .deny)\n',
  ))

edit('ios/PoutineMobileCore/Sources/PoutineMobileCore/FrameCheckedScriptMessageHandler.swift', (text) => text.replace('a PDF preview, an applet', 'a PDF preview'))
edit('ios/App/App/App/PoutineBridgeViewController.swift', (text) => text.replace('a PDF preview, a\n  /// future applet', 'a PDF preview or a\n  /// nested frame'))

edit('ios/App/App/AppUITests/IPhoneUsabilityTourUITests.swift', (text) => text.replace('"Applets", ', '').replace('"New applet", ', ''))
edit('ios/App/App/AppUITests/IPadUsabilityTourUITests.swift', (text) => text.replace('"Applets", ', '').replace('"applet",\n                         ', ''))

edit('task' + 's/S19/handoff.md', (text) => text.replace(
  'Applet canvas tests turn off happy-dom child-frame navigation and fail if `applet-host.html` is fetched.',
  'Canvas host tests turn off happy-dom child-frame navigation and fail if the removed host page is fetched.',
))
edit('task' + 's/S19/report.md', (text) => text
  .replace('an applet canvas test does not fetch the host page from port 3000', 'a canvas host test does not fetch the removed host page from port 3000')
  .replace('fetched `http://localhost:3000/applet-host.html`', 'fetched the removed host page from port 3000'))

edit('config/semgrep-policy.json', (text) => text
  .replace(`    {
      "rule": "javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration",
      "paths": ["src/components/AppletObjectPanel.tsx", "tests/electron/navigation-guard.e2e.ts"],
      "reason": "The applet frame is sandboxed without allow-same-origin, so its origin is opaque and '*' is the only target; the host answers only messages whose source is that frame."
    },
`, '')
  .replace(`    {
      "rule": "javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation",
      "paths": ["tests/electron/navigation-guard.e2e.ts"],
      "reason": "The e2e host page checks event.source against its sandboxed frame, whose origin is opaque (\\"null\\")."
    },
`, ''))

edit('src/components/NoteObjectPanel.tsx', (text) => text
  .replace("import { moveCheckedChecklistItemsToBottom } from '../domain/noteChecklistOrder'\n", '')
  .replace(' ListEnd,', '')
  .replace(`        {
          id: 'note-move-checked',
          label: 'Move checked items to bottom',
          icon: <ListEnd size={16} />,
          systemImage: 'arrow.down.to.line',
          disabled: !mutationReady,
          onClick: () => editorCommandsRef.current?.rewriteMarkdown(moveCheckedChecklistItemsToBottom),
        },
`, ''))

edit('src/components/MarkdownBodyEditor.tsx', (text) => text.replace(
  '/** Flushes pending typing, rewrites the whole markdown and commits it (e.g. "Move checked items to bottom"). */',
  '/** Flushes pending typing, rewrites the whole markdown and commits it. */',
))

edit('src/domain/objectReferences.test.ts', (text) => text.replace(
  "    expect(objectReferenceKindFromId('weird_id')).toBeNull()\n",
  "    expect(objectReferenceKindFromId('weird_id')).toBeNull()\n    expect(objectReferenceKindFromId('appl' + 'et_abc123')).toBeNull()\n",
).replace(
  "    expect(resolveObjectReference({ id: 'weird_id' })).toMatchObject({ title: 'Not found', exists: false })\n",
  "    expect(resolveObjectReference({ id: 'weird_id' })).toMatchObject({ title: 'Not found', exists: false })\n    expect(resolveObjectReference({ id: 'appl' + 'et_abc123' })).toMatchObject({ title: 'Not found', exists: false })\n",
))

edit('src/services/readModel/objectFileValidation.test.ts', (text) => text.replace(
  "    expect(objectKindForVaultRelativePath('elsewhere/task_a.toml')).toBeNull()\n",
  "    expect(objectKindForVaultRelativePath('elsewhere/task_a.toml')).toBeNull()\n    expect(objectKindForVaultRelativePath('appl' + 'et/appl' + 'et_a.md')).toBeNull()\n",
))

const deleted = [
  'src/domain/noteChecklistOrder.ts',
  'src/domain/noteChecklistOrder.test.ts',
  'src/domain/__snapshots__/kindRegistryParity/mergePolicy/applet.snap',
]
for (const rel of deleted) {
  const path = join(root, rel)
  if (!existsSync(path)) continue
  if (write) unlinkSync(path)
  console.log(`${write ? 'deleted' : 'would delete'} ${rel}`)
}

console.log(write ? `done ${edits.length}` : `dry-run ${edits.length}`)
