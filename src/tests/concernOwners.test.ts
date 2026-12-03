// @vitest-environment node
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { vaultGitignoreLinesFromExclusions } from '../../electron/vaultGitExclusions'

import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isEmptyCatch, parseConcernArgs, runConcernOwners } from '../../scripts/check-concern-owners.mjs'
import concernPolicy from '../../config/concern-owner-policy.json' with { type: 'json' }
import concernAllowlist from '../../config/concern-owner-allowlist.json' with { type: 'json' }
import { useTempDirs } from '../test/tempDirs'
import { at } from '../test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

/** The fixture cases call the checker in process. A spawn per case was most of this file's time. */
function run(args: string[]): { status: number; output: string } {
  const lines: string[] = []
  const write = (...parts: unknown[]) => {
    lines.push(parts.map((part) => (typeof part === 'string' ? part : String(part))).join(' '))
  }
  const log = vi.spyOn(console, 'log').mockImplementation(write)
  const warn = vi.spyOn(console, 'warn').mockImplementation(write)
  const error = vi.spyOn(console, 'error').mockImplementation(write)
  try {
    return { status: runConcernOwners(parseConcernArgs(args)), output: lines.join('\n') }
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught)
    return { status: 1, output: lines.concat(message).join('\n') }
  } finally {
    log.mockRestore()
    warn.mockRestore()
    error.mockRestore()
  }
}

/** Checks a temporary tree of `files` against `checks` pins, with an optional policy file body. */
function scanTree(
  files: Record<string, string>,
  checks: Record<string, unknown>,
  policy?: object,
): { status: number; output: string } {
  return scanTreeWith(files, { checks }, policy)
}

/** Checks a temporary tree of `files` against a whole allowlist body. */
function scanTreeWith(files: Record<string, string>, allowlist: object, policy?: object): { status: number; output: string } {
  const root = temp.make('poutine-concern-')
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    writeFileSync(join(root, 'allowlist.json'), JSON.stringify(allowlist))
    const args = ['--root', root, '--allowlist', join(root, 'allowlist.json')]
    if (policy) {
      writeFileSync(join(root, 'policy.json'), JSON.stringify(policy))
      args.push('--policy', join(root, 'policy.json'))
    }
    return run(args)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const killCall = 'process' + ".kill(pid, 'SIG' + 'TERM')"
const spawnCall = 'spawn' + "('tool')"
const mulberryStep = '0x6d2b' + '79f5'
// Split so this file's own bad examples are not raw skips (ci-no-silent-skip).
const rawSkip = (call: string) => `${call}.${'skip'}`

describe('concern owner policy (config/concern-owner-policy.json)', () => {
  // Concerns that guard data integrity, security or a past bug. None may be warn-only.
  const strict = [
    'child-process', 'child-process-script', 'git-argv-path-spread', 'child-chunk-decode', 'fetch-timeout', 'hand-rolled-abort', 'backoff-owner', 'http-client-owner', 'supervised-spawn-owner', 'process-signal', 'secret-on-argv', 'approval-sentinel', 'atomic-write',
    'keyed-promise-map', 'limits-literal', 'line-split', 'loopback-literal',
    'vault-fs-raw', 'dir-create', 'symlink-probe', 'nonce-store', 'file-protection', 'swift-raw-write', 'network-error-owner',
    'provider-key-loopback', 'path-contain', 'swift-toolchain', 'bin-shim-spawn',
    'ps-whole-system-command', 'process-start-ps', 'vault-backup-copy', 'vault-copy-holds-repo-lock', 'person-merge', 'chat-delete-owner', 'file-intake-cap', 'media-type-table', 'mcp-one-executor',
    'note-asset-copy', 'vault-flush', 'vault-format-gate', 'component-install-owner',
    'ollama-model-fetch-owner', 'no-registry-hosts-outside-owner', 'debounced-save', 'rollback-conditional-write',
    'toml-scalar-owner', 'chat-provider-owner', 'settings-patch-owner', 'seeded-prng-owner', 'string-path-join',
    'restore-moves-leftovers', 'ollama-off-loopback', 'packaged-env-seams', 'diagnostic-excerpt', 'element-diagnostic-probe', 'viz-frame',
    'diagnostics-export-owner', 'vault-log-retention', 'query-embedding', 'entitlements-per-binary', 'version-source',
    'read-unavailable-copy', 'error-message-reason', 'app-error-entry', 'app-error-list', 'eval-view-set', 'provider-error-body', 'sql-in-list', 'direct-run-argv',
    'electron-session-policy',
    'context-menu-owner',
    'window-crash-handlers',
    'component-pane-owner',
    'reduced-motion-owner', 'smooth-scroll-unguarded',
    'conflict-inbox-parse', 'text-fold', 'ascii-only-fold', 'project-parent-write',
    'vault-tracked-path-owner', 'extract-verifies-integrity', 'relay-import-verifies-device',
    'focus-restore-owner', 'recurrence-picker', 'hover-guard', 'permission-owner', 'consent-owner', 'shared-helper-declaration', 'shared-helper-inline',
    'ci-no-silent-skip', 'web-search-url', 'search-query-owner', 'object-picker-owner', 'combobox-keys-owner', 'sqlite-open-without-secure-delete',
    'model-id-literal',
    'link-address', 'id-kind-prefix', 'haptics-owner', 'windowing-owner', 'list-virtualize-off', 'dictation-owner', 'toml-parse-owner',
    'device-timezone-read', 'power-owner',
    'live-table-insert', 'note-diff-toggle', 'floating-extract-flashcards', 'floating-panel-actions',
    'view-cell-link', 'view-cell-format', 'markdown-render-owner',
    'stream-reader', 'prompt-untrusted-block', 'bulk-targets', 'serial-queue-owner', 'bounded-cache-owner', 'register-plugin-once',
    'appl' + 'et-token', 'move-checked-to-bottom', 'sync-error-classifier',
  ]

  it('lists only known concerns, and none that guards integrity or security', () => {
    const { warnOnRise } = concernPolicy
    expect(warnOnRise).toEqual([])
    // An empty tree passes every count; the summary line names every hit-count concern.
    const summary = scanTree({}, {}).output.match(/^concern owners: (.*), accelerator-unique, swallowed-catch-cleanup, vault-gitignore-source, dependency-min-versions, install-scripts-allowlist, mock-export-keys, error-class-consumed, retired-names match/m)
    const ids = summary ? at(summary, 1).split(', ') : []
    expect([...strict, ...warnOnRise].sort()).toEqual([...ids].sort())
  })

  it('rejects a policy that names an unknown concern', () => {
    const result = scanTree({}, {}, { warnOnRise: ['line-splitt'] })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('warnOnRise names unknown concerns: line-splitt')
  })

  it('counts a literal bundle version in an Info.plist and ignores the version variable', () => {
    const literal = '<key>CFBundleShortVersionString</key>\n<string>1.0</string>\n'
    const variable = '<key>CFBundleShortVersionString</key>\n<string>$(MARKETING_VERSION)</string>\n'
    const failed = scanTree({ 'ios/App/Info.plist': literal }, { 'version-source': {} })
    expect(failed.status).not.toBe(0)
    expect(failed.output).toContain('version-source: ios/App/Info.plist')
    expect(scanTree({ 'ios/App/Info.plist': variable }, { 'version-source': {} }).status).toBe(0)
  })

  it('warns on a rise of a warn-only concern and fails on a rise of a strict one', () => {
    const files = { 'electron/rows.ts': "const rows = text.split('\\n')\nconst more = text.split('\\n')\n" }
    const warned = scanTree(files, { 'line-split': { 'electron/rows.ts': 1 } }, { warnOnRise: ['line-split'] })
    expect(warned.status).toBe(0)
    expect(warned.output).toContain('warning (warn-only, config/concern-owner-policy.json): line-split: electron/rows.ts rose from 1 to 2')
    const failed = scanTree(files, { 'line-split': { 'electron/rows.ts': 1 } }, { warnOnRise: [] })
    expect(failed.status).not.toBe(0)
    expect(failed.output).toContain('line-split: electron/rows.ts rose from 1 to 2')
  })

  it('fails a second chat provider interface or chat stream event type, and passes the owner and imports', () => {
    const pins = { 'chat-provider-owner': {} }
    const ok = scanTree({
      'src/services/chatProvider.ts': 'export interface ChatProvider {}\nexport type ChatStreamEvent = AiResponse\n',
      'src/services/user.ts': "import { type ChatProvider, type ChatStreamEvent } from './chatProvider'\nexport type AgentStreamEvent = { type: string }\n",
    }, pins)
    expect(ok.status).toBe(0)
    for (const text of ['export interface LlmChatProvider { stream(): void }', 'type ModelStreamChunk = { text: string }', 'export type ChatStreamDelta<T> = T']) {
      const failed = scanTree({ 'src/services/other.ts': `${text}\n` }, pins)
      expect(failed.status).not.toBe(0)
      expect(failed.output).toContain('chat-provider-owner: src/services/other.ts')
    }
  })

  it('passes a fall with a note that names --write', () => {
    const result = scanTree({ 'electron/rows.ts': "const rows = text.split('\\n')\n" }, {
      'line-split': { 'electron/rows.ts': 3, 'electron/gone.ts': 1 },
      'child-process': { 'electron/gone.ts': 2 },
    }, { warnOnRise: [] })
    expect(result.status).toBe(0)
    expect(result.output).toContain('note: line-split: electron/rows.ts fell from 3 to 1.')
    expect(result.output).toContain('note: child-process: electron/gone.ts fell from 2 to 0.')
    expect(result.output).toContain('check-concern-owners.mjs --write')
  })

  it('counts a script spawn only for child-process-script, as a strict cap, and not its kill', () => {
    const policy = { warnOnRise: ['child-process-script', 'line-split'] }
    const script = scanTree({
      'scripts/tool.mjs': `${spawnCall}\n${killCall}\ntext.split('\\n')\nimport { writeFileSync } from 'node:fs'\nwriteFileSync(path, text)\n`,
    }, {}, policy)
    expect(script.status).toBe(0)
    const strict = scanTree({ 'scripts/tool.mjs': `${spawnCall}\n` }, {}, { warnOnRise: [] })
    expect(strict.status).not.toBe(0)
    expect(strict.output).toContain('child-process-script: scripts/tool.mjs')
    expect(script.output).not.toContain('child-process: scripts/tool.mjs')
    expect(script.output).not.toContain('process-signal: scripts/tool.mjs')
    expect(script.output).not.toContain('vault-fs-raw: scripts/tool.mjs')
    expect(script.output).toContain('line-split: scripts/tool.mjs')
    const vaultWrite = "import { writeFileSync, mkdirSync } from 'node:fs'\nwriteFileSync(path, text)\nmkdirSync(dir)\n"
    const kept = scanTree({ 'scripts/audit-vault-keyword-leaks.mjs': vaultWrite }, {}, policy)
    expect(kept.status).not.toBe(0)
    expect(kept.output).toContain('vault-fs-raw: scripts/audit-vault-keyword-leaks.mjs')
    expect(kept.output).toContain('dir-create: scripts/audit-vault-keyword-leaks.mjs')
    const devVault = scanTree({ 'scripts/dev/ios-open-panel.mjs': vaultWrite }, {}, policy)
    expect(devVault.output).toContain('vault-fs-raw: scripts/dev/ios-open-panel.mjs')
    const helper = scanTree({
      'scripts/lib/splitLines.mjs': "export function splitLines(text) {\n  return text.split('\\n')\n}\n",
    }, {}, policy)
    expect(helper.output).not.toContain('line-split: scripts/lib/splitLines.mjs')
    for (const path of ['electron/tool.ts', 'src/tool.ts']) {
      const result = scanTree({ [path]: `${spawnCall}\n` }, {}, policy)
      expect(result.status).not.toBe(0)
      expect(result.output).toContain(`child-process: ${path}`)
      expect(result.output).not.toContain('child-process-script')
    }
  })

  it('counts a production spawn but not one in the test support under src/test/', () => {
    const policy = { warnOnRise: [] }
    expect(scanTree({ 'src/test/gitFixture.ts': `${spawnCall}\n` }, {}, policy).status).toBe(0)
    expect(scanTree({ 'src/gitFixture.ts': `${spawnCall}\n` }, {}, policy).status).not.toBe(0)
    const rawFs = "import { mkdirSync, writeFileSync } from 'node:fs'\nmkdirSync('a', { recursive: true })\nwriteFileSync('a/b', 'x')\n"
    expect(scanTree({ 'src/test/fsFixture.ts': rawFs }, {}, policy).status).toBe(0)
    expect(scanTree({ 'src/fsFixture.ts': rawFs }, {}, policy).status).not.toBe(0)
  })
})

describe('concern owner primitives', () => {
  it('rejects a new file, including split-string evasions of kill, env, and write', () => {
    const root = temp.make('poutine-concern-')
    try {
      const allowlist = join(root, 'allowlist.json')
      writeFileSync(allowlist, JSON.stringify({
        checks: {
          'child-process': {},
          'secret-on-argv': {},
          'approval-sentinel': {},
          'atomic-write': {},
          'symlink-probe': {},
        },
      }))
      mkdirSync(join(root, 'electron'))
      writeFileSync(join(root, 'electron/again.ts'), [
        "import { spawn } from 'node:child_process'",
        "spawn('tool', ['--' + 'env', 'POUTINE_BRIDGE_TOKEN=' + secret])",
        "process['kil' + 'l'](pid)",
        "const absent = '\\u0000absent'",
        "fs['write' + 'FileSync'](path, bytes, { mode: 0o600 })",
        'lstatSync(path)',
      ].join('\n'))
      const result = run(['--root', root, '--allowlist', allowlist])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/child-process: electron\/again\.ts/)
      expect(result.output).toMatch(/process-signal: electron\/again\.ts/)
      expect(result.output).toMatch(/secret-on-argv: electron\/again\.ts/)
      expect(result.output).toMatch(/approval-sentinel: electron\/again\.ts/)
      expect(result.output).toMatch(/atomic-write: electron\/again\.ts/)
      expect(result.output).toMatch(/symlink-probe: electron\/again\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an addEnv-style helper that carries a secret', () => {
    const result = scanTree({ 'electron/helper.ts': "addEnv(args, 'POUTINE_BRIDGE_TOKEN', secret)\n" }, { 'secret-on-argv': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/secret-on-argv: electron\/helper\.ts/)
  })

  it('does not count an atomic write inside its owners', () => {
    const body = "writeFileSync(path, bytes, { mode: 0o600 })\n"
    const result = scanTree({
      'electron/atomicWrite.ts': body,
      'swift/PoutineSyncCore/Sources/PoutineVaultPathPosix/PosixVaultPathFiles.swift': body,
      'electron/other.ts': body,
    }, { 'atomic-write': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/atomic-write: electron\/other\.ts/)
    expect(result.output).not.toMatch(/atomicWrite\.ts/)
    expect(result.output).not.toMatch(/PosixVaultPathFiles/)
  })

  it('does not count a symlink probe inside the vault-path owners', () => {
    const body = 'lstatSync(path)\n'
    const result = scanTree({
      'swift/PoutineSyncCore/Sources/PoutineVaultPathPosix/PosixVaultPathFiles.swift': body,
      'electron/other.ts': body,
    }, { 'symlink-probe': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/symlink-probe: electron\/other\.ts/)
    expect(result.output).not.toMatch(/PosixVaultPathFiles/)
  })

  it('rejects a pinned file whose hit count rose', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      writeFileSync(join(root, 'electron/again.ts'), "spawn('one')\nspawn('two')\n")
      const allowlist = join(root, 'allowlist.json')
      writeFileSync(allowlist, JSON.stringify({
        checks: {
          'child-process': { 'electron/again.ts': 1 },
          'secret-on-argv': {},
          'approval-sentinel': {},
          'atomic-write': {},
          'symlink-probe': {},
        },
      }))
      const result = run(['--root', root, '--allowlist', allowlist])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/child-process: electron\/again\.ts rose from 1 to 2/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a new copy of each added concern', () => {
    const root = temp.make('poutine-concern-')
    try {
      const ids = [
        'child-process', 'secret-on-argv', 'approval-sentinel', 'atomic-write', 'symlink-probe',
        'nonce-store', 'line-split', 'file-protection', 'keyed-promise-map', 'text-fold', 'sync-error-classifier',
        'loopback-literal', 'path-contain', 'swift-toolchain', 'limits-literal',
      ]
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: Object.fromEntries(ids.map((id) => [id, {}])) }))
      mkdirSync(join(root, 'electron'), { recursive: true })
      mkdirSync(join(root, 'ios/Old'), { recursive: true })
      writeFileSync(join(root, 'electron/ban.ts'), [
        'throw replayedNonce(id)',
        "const rows = text.split('\\n')",
        'file.setAttributes([.protectionKey: .complete])',
        'const chains = new Map<string, Promise<void>>()',
        // L10N-17 (D11): the upper-case form is the planted violation; the lower-case form is the same pattern.
        'const folded = name.toLocaleUpperCase()',
        "const host = '127.0.0.1'",
        'if (file.startsWith(root)) return true',
        'const cap = buffer.slice(0, 2000)',
        'const dropped = /timed ?out|connection reset/i.test(message)',
      ].join('\n'))
      writeFileSync(join(root, 'ios/Old/Package.swift'), '// swift-tools-version: 5.9\n')
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      for (const id of ['nonce-store', 'line-split', 'file-protection', 'keyed-promise-map', 'text-fold', 'sync-error-classifier', 'loopback-literal', 'path-contain', 'limits-literal']) {
        expect(result.output).toMatch(new RegExp(`${id}: electron/ban.ts`))
      }
      expect(result.output).toMatch(/swift-toolchain: ios\/Old\/Package.swift/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    // AI9 / C5: a model id written outside the catalog JSON (a judge default, a remote default).
    ['model-id-literal', 'src/eval/judgeDefault.ts', "const judge = 'qwen3.6:27b'\nconst api = \"gpt-4.1\"\nconst note = 'qwen3.6:27b is slow'\n", 2],
    // PV10: a second web search URL builder; PV2: a node:sqlite file opened without secure_delete.
    ['web-search-url', 'src/components/WorkspaceOverlayMenus.tsx', "const url = `https://www.google.com/search?q=${text}`\nconst alt = 'https://duckduckgo.com/?q=' + text\n", 3],
    ['sqlite-open-without-secure-delete', 'electron/otherStore.ts', "const db = new DatabaseSync(path)\n", 1],
    // R9b / N10: a picker built outside the object picker owner: its own result listbox, its own
    // debounced search hook, a raw result limit, an object search asked for a literal row count.
    // B15: a second recurrence or cron control outside RecurrencePicker.
    ['recurrence-picker', 'src/components/RoutineWhenField.tsx', 'const rule = parseCronPreset(value)\nconst text = formatTaskRecurrence(rule)\n<div className="recurrence-picker-days" />\n<TextInput label="Cron expression" />\n', 4],
    // B6: a combobox that handles its list keys or writes its own ARIA outside useComboboxKeys.
    ['combobox-keys-owner', 'src/components/TagPicker.tsx', "const list = <ResultList items={rows} />\nif (event.key === 'ArrowDown') next()\nswitch (event.key) { case 'Home': first() }\n<input role=\"combobox\" aria-activedescendant={id} />\n<input role={open ? 'combobox' : undefined} />\n", 5],
    ['object-picker-owner', 'src/components/NotePicker.tsx', 'const list = <span role="listbox">{rows}</span>\nconst rows = useDebouncedNoteSearch(query)\nexport const notePickerResultLimit = 10\nconst found = searchObjectReferences(query, 8)\nconst one = searches.forKind(kind)(text, 3)\n', 5],
    // CMP1: only electron/components/ installs components; nothing runs docker or colima at all.
    ['component-install-owner', 'electron/fetcher.ts', "await run('/usr/bin/tar', ['-xzf', file, '-C', dir])\nconst url = `${base}/${repo}/resolve/${revision}/${name}`\n", 2],
    ['component-install-owner', 'electron/components/compose.ts', `await ${'exec' + 'File'}('docker', ['compose', 'up', '-d'])\n`, 1],
    ['ollama-model-fetch-owner', 'src/app/importModel.ts', "await fetchWithTimeout(fetch, `${base}/api/create`, { method: 'POST', body })\n", 1],
    // V9/D2: the OS network signal read, or a failed connection worded, outside the reachability owners.
    ['network-error-owner', 'src/components/SyncPanel.tsx', "const online = navigator.onLine\nthrow new Error(`Unable to connect to ${host}`)\n", 2],
    ['network-error-owner', 'electron/trackerRelay.ts', "if (!net.isOnline()) return\n", 1],
    ['network-error-owner', 'mac/Helper/Sources/Watch.swift', "let monitor = NWPathMonitor()\n// a comment naming navigator.onLine is not a read\n", 1],
    // J2 / AI2: a provider response body thrown as the error text (raw JSON on screen).
    ['provider-error-body', 'src/services/aiProviders.ts', "if (!response.ok) throw new Error(await response.text())\nconst message = await response.text() || `${response.status}`\n", 2],
    // CMP2: an install button or a source save outside Settings -> Components.
    ['component-pane-owner', 'src/components/OnDeviceModelsSettings.tsx', "void platformApi()?.componentsInstall?.(['mlx-lm'])\nawait api.componentSourceSave({ ecosystem: 'pypi', url: null })\n", 2],
    ['no-registry-hosts-outside-owner', 'electron/modelDownload.ts', "const endpoint = 'https://' + 'huggingface.co'\nconst release = 'https://github.com/o/r/releases/download/v1/a.tgz'\n", 2],
    // Z7: a rollback that overwrites whatever is on disk now; VF1: a second TOML encoder.
    ['rollback-conditional-write', 'src/services/chatVault.ts', 'async function rollbackAppendedChatFile(path: string, previous: string) {\n  await queueVaultTextWrite(path, previous)\n}\n', 1],
    // CH8: a string path join, or a base name by split/lastIndexOf, outside the path helper.
    ['string-path-join', 'src/services/extra.ts', 'const a = `${root}/${rel}`\nconst b = `${vaultPath.replace(/\\/+$/u, \'\')}/${rel}`\nconst c = relativePath.split(\'/\').pop()\nconst d = filePath.lastIndexOf(\'/\')\n', 4],
    ['toml-scalar-owner', 'src/domain/objectYaml.ts', 'function tomlString(v: string) { return JSON.stringify(v) }\n', 1],
    // D8 (VF9): a TOML parser or writer imported outside the one TOML owner.
    ['toml-parse-owner', 'src/learn/domain/packs.ts', "import { parse } from 'smol-toml'\nconst writer = await import('smol-toml')\n", 2],
    // ST1: a whole settings snapshot or a map read-modify-write from a renderer; CH2: a copied PRNG.
    ['settings-patch-owner', 'src/app/useAppShellSideEffects.ts', 'void platformApi()?.writeAppSettings?.(patch)\nawait store.writeAppSettingsEntries(key, change)\n', 2],
    ['seeded-prng-owner', 'src/app/personResolverParity.test.ts', `state = (state + ${mulberryStep}) >>> 0\n`, 1],
    // Y11: a raw skip in a test, which skips silently under CI.
    ['ci-no-silent-skip', 'electron/sandboxEscape.test.ts', `const suite = environment.launcher ? describe : ${rawSkip('describe')}\n${rawSkip('it')}If(!tool)('runs', () => {})\n`, 2],
    ['ci-no-silent-skip', 'src/learn/kernel/kernelNetworkBlock.test.ts', `it('runs', (ctx) => { if (!python) ${rawSkip('ctx')}() })\n`, 1],
    ['ci-no-silent-skip', 'swift/PoutineGitCore/Tests/PoutineGitCoreTests/LoopbackGitHttpServer.swift', `throw ${'XCT' + 'Skip'}("python3 http.server could not start")\n`, 1],
    ['ci-no-silent-skip', 'ios/App/App/AppUITests/IPadUsabilityTourUITests.swift', `guard isPad else { throw ${'XCT' + 'Skip'}("iPad tour") }\n`, 1],
    // SY3: a restore checkout with no move of the leftovers before it (and no interrupted swap to finish).
    ['restore-moves-leftovers', 'electron/gitRepoBackupStore.ts', 'async function restore(root: string) {\n  await swapInGitDir(root, staging)\n  await finishRestoreCheckout(root, [])\n}\n', 1],
    // Decision 8: Ollama never leaves 127.0.0.1 except through the sealed LAN relay.
    ['ollama-off-loopback', 'electron/ollamaShare.ts', "env.OLLAMA_HOST = '0.0.0.0:11434'\nexecFile('launchctl', ['setenv', 'OLLAMA_ORIGINS', '*'])\n", 2],
    ['ollama-off-loopback', 'electron/ollamaProxy.ts', "const ollama = 'http://127.0.0.1:11434'\ncreateServer(forwardTo(ollama)).listen(11435, '0.0.0.0')\n", 2],
    ['ollama-off-loopback', 'mac/Helper/OllamaBridge.swift', 'let listener = try NWListener(using: .tcp) // forwards to Ollama\n', 1],
    // SC1: a launch-environment seam read outside electron/devOnlyEnv.ts, from process.env or a passed env.
    ['packaged-env-seams', 'electron/helperPath.ts', "const helper = process.env.POUTINE_SPEECH_HELPER\nconst url = env.ELECTRON_RENDERER_URL\nconst port = Number(process.env[name])\n", 3],
    // V2: note text in a diagnostics helper or a logger call; OB4: a third diagnostics export writer.
    ['diagnostic-excerpt', 'src/components/Editor.tsx', "function editorDiagnosticDetails(value: string) {\n  return { length: value.length, excerpt: value.slice(0, 120) }\n}\npoutineRuntimeLogger.info('editor.save', { excerpt: body })\n", 2],
    // D1e: an inline element probe (truncated className) outside describeElement.
    ['element-diagnostic-probe', 'src/components/Editor.tsx', 'const label = element.className.slice(0, 160)\n', 1],
    ['viz-frame', 'src/learn/viz/Extra.tsx', '<figure className="learn-viz-root learn-viz-extra learn-viz-figure">\n', 1],
    // SY8: an extract that reports "verified" without the gzip CRC check or git fsck.
    ['extract-verifies-integrity', 'electron/gitRepoBackupStore.ts', "  async function extractVaultGitRepoArchive(root: string) {\n    await run('tar', ['-xzf', path])\n    await verifyArchiveIntegrity(path)\n  }\n", 1],
    // SY10: a relay round that imports a fetched peer branch without checking its device's signed head.
    ['relay-import-verifies-device', 'swift/PoutineGitCore/Sources/PoutineGitCore/RemoteRelaySyncService.swift', '  private func runRound() async {\n    for peer in fetched {\n      _ = await applyFetchedPeerBranch(peer, fetchedInto: staging)\n    }\n  }\n', 1],
    // SY4: a committer with its own extension or dot-segment filter is a second tracking policy.
    ['vault-tracked-path-owner', 'electron/workspaceGit.ts', "return path.split('/').every((p) => !p.startsWith('.'))\nconst ok = exts.has(extname(path))\n", 2],
    ['vault-tracked-path-owner', 'swift/PoutineGitCore/Sources/PoutineGitCore/Stage.swift', '  func stageAllVaultFiles(repoPath: URL) {\n    let keep = paths.filter { !$0.hasPrefix(".") }\n  }\n', 1],
    // SJ4: a mutation coordinator that does not check a new parent against the vault's ancestry.
    ['project-parent-write', 'src/app/importPorts.ts', 'const mutations = createObjectMutationCoordinator({\n  currentObjectById: () => undefined,\n})\n', 1],
    // L10N-2: an ASCII-only fold of a display name drops every non-Latin name.
    ['ascii-only-fold', 'src/app/personLookup.ts', "const key = name.replace(/[^a-z0-9]+/g, '')\n", 1],
    ['diagnostics-export-owner', 'src/services/supportExport.ts', "await writeFile(join(root, 'diagnostics', 'export.jsonl'), log)\nawait api.writeFile(diagnosticExportPath, text)\n", 2],
    // J6-1: a query embedded outside semanticSearchRows skips the consent gate.
    ['query-embedding', 'src/app/globalSearch.ts', "const [vector] = await embedOllamaTexts(model, [query], baseUrl)\nawait fetch(`${base}/api/embed`, { method: 'POST', body })\n", 2],
    // RL3: a second entitlements map beside scripts/mac-sign.mjs entitlementsForSignedPath.
    ['entitlements-per-binary', 'electron/resignHelpers.mjs', "const plist = 'mac/Host/PoutineInherit.entitlements'\nrun('codesign', ['--sign', id, '--entitlements', plist, helper])\nconst map = { entitlementsInherit: plist }\n", 3],
    // SE8: read-unavailable copy outside readFailures.ts (a comment does not count); CW4: a raw error.message as a result's reason.
    ['read-unavailable-copy', 'src/app/readModelListRows.ts', "// when the read model is unavailable\nconst error = `SQLite ${kind} read model is unavailable.`\nconst text = 'The vault index is unavailable right now.'\n", 2],
    ['read-unavailable-copy', 'src/app/projectLocation.ts', "const a = 'The vault index is not ready to check that parent.'\nconst b = 'The workspace index is not ready yet.'\nconst c = 'SQLite index is unavailable.'\nconst d = 'The icon is not ready.'\n", 3],
    // PF3: an unchunked `IN (?, …)` list outside sqlInList.ts.
    ['sql-in-list', 'src/services/readModel/objectRefs.ts', "const sql = `SELECT * FROM t WHERE id IN (${ids.map(() => '?').join(', ')})`\n", 1],
    ['error-message-reason', 'electron/vaultIpc.ts', "return { ok: false, reason: error instanceof Error ? error.message : 'Unable to open.' }\nconst detail = { message: caught.message }\n", 1],
    // X6: a tray entry with raw error text skips the entry owner (and the clear errno copy).
    ['app-error-entry', 'src/app/orchestrators/noteOrchestrators.ts', "ctx.showAppError({ path, message: errorMessageOr(error, 'Unable to save note.') })\nctx.showAppError({ path: failed.path ?? p, message: failed.message })\n", 2],
    // X6: a shared error list producers replace, instead of one notice per error.
    ['app-error-list', 'src/app/contexts/VaultSettingsContext.tsx', "const [vaultErrors, setVaultErrors] = useState<AppErrorEntry[]>([])\nctx.setVaultErrors([entry])\n", 3],
    // W4: a session, window or view that skips electron/browserSessionPolicy.ts, and a defaultSession left without the app policy.
    ['electron-session-policy', 'electron/relayFetch.ts', "const relay = session.fromPartition('relay', { cache: false })\nconst other = session.fromPath('/tmp/p')\n", 2],
    ['electron-session-policy', 'electron/main.ts', "const win = new BrowserWindow({ width: 800, webPreferences: { sandbox: false } })\nconst view = new WebContentsView(options)\nconst popup = new BrowserView({ webPreferences: preferencesFor(x) })\n", 3],
    ['electron-session-policy', 'electron/main.ts', "installAppSessionPolicy(session.fromPartition('persist:app'), origin)\nsession.defaultSession.webRequest.onHeadersReceived(handler)\n", 1],
    // SM1: a second native context-menu handler outside electron/contextMenu.ts.
    ['context-menu-owner', 'electron/main.ts', "view.webContents.on('context-menu', (_event, params) => menu.popup())\n", 1],
    // MB-4: a long-lived model server that does not pass idleTimeoutMs, including one written in the owner.
    ['supervised-spawn-owner', 'electron/mlxServer.ts', "spawnSupervised('mlx-server', python, ['-m', 'mlx_lm.server'], { stdio: 'ignore' })\n", 1],
    ['supervised-spawn-owner', 'electron/processSupervisor.ts', "spawn('python', ['-m', 'mlx_lm.server', '--port', port])\n", 1],
    // OB1: a window with no crash handlers (a renderer crash is a blank window with nothing logged).
    ['window-crash-handlers', 'electron/main.ts', 'const win = new BrowserWindow({ show: false })\nconst other = new BrowserWindow({})\nattachWindowCrashHandlers(win, deps)\n', 1],
    // W16: Reduce Motion read outside motion.css / motionHooks.ts; A11-12: a smooth scroll outside scrollBehavior().
    ['reduced-motion-owner', 'src/styles/sync.css', '@media (prefers-reduced-motion: reduce) {\n  .spin { animation: none; }\n}\n', 1],
    ['reduced-motion-owner', 'src/components/Editor.tsx', "const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches\n", 1],
    ['smooth-scroll-unguarded', 'src/components/AssistantChat.tsx', "messages.scrollTo({ top: 0, behavior: 'smooth' })\n", 1],
    ['smooth-scroll-unguarded', 'src/styles/chat.css', '.messages { scroll-behavior: smooth; }\n', 1],
    // S26: a direct-run check that a symlinked path defeats (the --staged gate ran nothing and passed).
    ['direct-run-argv', 'electron/tool.ts', "if (process.argv[1] === fileURLToPath(import.meta.url)) main()\nconst run = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href\n", 2],
    ['swift-raw-write', 'swift/PoutineGitCore/Sources/PoutineGitCore/Note.swift', 'try data.write(to: url, options: .atomic)\n', 1],
    // L1 / C3: a second object-link address, or an id prefix standing in for a kind.
    ['link-address', 'src/domain/paperInk.ts', "const url = 'poutine://object/task_1'\n", 1],
    ['id-kind-prefix', 'src/domain/paperInk.ts', "if (objectId.startsWith('task_')) return objectId\n", 1],
    // C12: a second copy of the eval viewer tabs.
    ['eval-view-set', 'src/components/PhoneNavigationShell.tsx', "const EVAL_VIEWS = new Set(['test-gen', 'pairs', 'eval', 'model-comparison'])\n", 1],
    // A8: a toolbar insert that never reaches notes.insertLiveTable, and a hand-written live-table fence.
    ['live-table-insert', 'src/components/MarkdownBodyEditor.tsx', "case 'insert-view': setLiveTableMenu(null)\n", 1],
    ['live-table-insert', 'src/components/NoteObjectPanel.tsx', "const block = '```poutine-view\\nkind: task\\n```'\n", 1],
    // CUT-4: the note Diff toggle must not come back.
    ['note-diff-toggle', 'src/components/NoteObjectPanel.tsx', "{ id: 'note-view-diff', onClick: () => setViewMode('diff') }\n", 2],
    // CUT-2: an inline note Extract flashcards section is the floating overlay.
    ['floating-extract-flashcards', 'src/components/NoteObjectPanel.tsx', '<FlashcardExtractionSection\n  sourceId={note.id}\n  sourceText={() => bodyDraft}\n/>\n', 1],
    ['floating-panel-actions', 'src/styles/phone-actions.css', '.panel-overflow-anchor {\n  position: absolute;\n}\n', 1],
    ['floating-panel-actions', 'src/styles/phone-actions.css', '.workspace-panel-card:has(> .panel-overflow-anchor) {\n  --panel-overflow-anchor-reserve: 72px;\n}\n', 2],
    ['floating-panel-actions', 'src/styles/chat.css', '.phone-title-row .chat-panel-action-cluster-phone {\n  position: absolute;\n}\n', 1],
    ['floating-panel-actions', 'src/styles/chat.css', '.phone-title-row .linked-object-toggle {\n  position: absolute;\n}\n', 1],
    ['floating-panel-actions', 'src/styles/phone-actions.css', 'body.native-ios-chrome .native-panel-overflow-anchor {\n  position: absolute;\n}\n', 1],
    ['floating-panel-actions', 'src/styles/panels.css', '.shared-panel-header {\n  position: fixed;\n}\n', 1],
    // R26d: the corner header is a grid item over the body, never positioned; its reserve is read only in panels.css.
    ['floating-panel-actions', 'src/styles/panels.css', '.workspace-panel-card > .shared-panel-header-corner {\n  position: absolute;\n}\n', 1],
    ['floating-panel-actions', 'src/styles/forms-fields.css', '.schema-field {\n  padding-inline-end: var(--panel-header-reserve);\n}\n', 1],
    // A4: a view-block renderer must not open a tab or build an object link itself.
    ['view-cell-link', 'src/components/PoutineViewBlock.tsx', "openObjectReference(id)\n", 1],
    // D4d: a component that turns markdown into lines and guesses headings instead of rendering it.
    ['markdown-render-owner', 'src/components/DocsPanel.tsx', "line.replace(/^#{1,6}\\s*/, '')\nif (/^[A-Z][A-Za-z ]+$/.test(line)) return <h3 />\n", 2],
    ['markdown-render-owner', 'src/learn/components/ConceptPage.tsx', "const heading = /^\\s*#{1,6}\\s+(.*)$/u.exec(line)\n", 1],
    // A5: a view-block component drawing a raw field key, kind or group key instead of its label.
    ['view-cell-format', 'src/components/PoutineViewBlock.tsx', '<th scope="col">{rollup.field}</th>\n<p>{`${result.totalCount} ${spec.kind} rows`}</p>\n<th>{onSort ? <b /> : column}</th>\n', 3],
    // Z15: a second list windower (resize observer plus a scroll viewport); PF10: a list with windowing off.
    ['windowing-owner', 'src/components/JobsPanel.tsx', 'const observer = new ResizeObserver(update)\nconst view = { top: host.scrollTop, height: host.clientHeight }\n', 1],
    ['list-virtualize-off', 'src/components/ObjectList.tsx', '<VirtualizedDockList items={items} virtualize={false} />\n', 1],
    // R25: a recording surface composing the dictation readout itself instead of taking the owner's.
    ['dictation-owner', 'src/components/AssistantChat.tsx', "import { DictationAction } from './DictationAction'\n", 1],
    ['dictation-owner', 'src/components/quickCapture/QuickCaptureSheet.tsx', "const { DictationAction } = await import('../DictationAction')\n", 1],
    // C15: a second response-body reader. X3: JSON.stringify interpolated into a prompt tag.
    ['stream-reader', 'electron/providerRelay.ts', 'const reader = response.body.getReader()\n', 1],
    ['prompt-untrusted-block', 'src/eval/taskEvalPrompts.ts', 'return `<${name}>\\n${JSON.stringify(value)}\\n</${name}>`\n', 1],
    // UI-2 / X#14: a second declaration of a shared helper, including one repeated in its owner file.
    ['shared-helper-declaration', 'src/domain/routineCreation.ts', 'function pad2(value: number) { return "" }\n', 1],
    ['shared-helper-declaration', 'src/domain/dateKeys.ts', 'export function pad2(value: number) { return "" }\nfunction pad2(value: number) { return "" }\n', 1],
    // R4c / X#12: a local guard, an arrow copy and a renamed isRecord are copies too.
    ['shared-helper-declaration', 'electron/mcpOAuth.ts', 'function isRecord(value: unknown) { return Boolean(value) }\n', 1],
    ['shared-helper-declaration', 'src/platform/vaultIdentity.ts', 'const isStringArray = (item: unknown) => Array.isArray(item)\n', 1],
    ['shared-helper-declaration', 'src/domain/objectYaml.ts', 'function isPlainRecord(value: unknown) { return true }\n', 1],
    ['shared-helper-declaration', 'electron/atomicWrite.ts', 'function errnoCode(error: unknown) { return undefined }\nfunction isAbortError(error: unknown) { return false }\n', 2],
    ['shared-helper-declaration', 'src/app/nameFold.ts', 'function escapeRegExp(value) { return value }\n', 1],
    ['shared-helper-declaration', 'src/app/noteFind.ts', 'function createChangeSignal() { return { subscribe() {} } }\n', 1],
    ['shared-helper-declaration', 'src/app/draftSaveConcurrency.ts', 'function deepEqual(left: unknown, right: unknown) { return left === right }\n', 1],
    ['shared-helper-declaration', 'src/domain/deepEqual.ts', 'export function deepEqual(left: unknown, right: unknown) { return true }\nfunction deepEqual(left: unknown, right: unknown) { return true }\n', 1],
    ['shared-helper-declaration', 'src/domain/trackerMirror/mirrorPoutineFields.ts', 'function uniqueSorted(values: string[]) { return values }\n', 1],
    ['shared-helper-declaration', 'electron/windowSessionStore.ts', "function stringValue(value: unknown) { return typeof value === 'string' ? value.trim() : '' }\n", 1],
    ['shared-helper-declaration', 'src/learn/listening/spokenScript.ts', 'function stableJsonValue(value: unknown): string { return JSON.stringify(value) }\n', 1],
    ['shared-helper-declaration', 'src/domain/routineCreation.ts', 'var clamp = (value: number) => value\n', 1],
    ['shared-helper-declaration', 'src/domain/routineCreation.ts', 'export default function pad2(value: number) { return "" }\n', 1],
    // The inline body of a shared helper, written under another name or none.
    ['shared-helper-inline', 'electron/main.ts', "const slashed = path.split('\\\\').join('/')\n", 1],
    ['shared-helper-inline', 'src/domain/objectStorage.ts', "const slashed = path.replaceAll('\\\\', '/')\n", 1],
    ['shared-helper-inline', 'src/domain/objectStorage.ts', "const slashed = path.replace(/\\\\/g, '/')\n", 1],
    ['shared-helper-inline', 'src/domain/cron.ts', "const text = String(minute + 1).padStart(2, '0')\n", 1],
    ['shared-helper-inline', 'src/services/remoteImageCache.ts', "const hex = byte.toString(16).padStart(2, '0')\n", 1],
    ['shared-helper-inline', 'electron/atomicWrite.ts', 'const code = (error as NodeJS.ErrnoException)?.code\n', 1],
    ['shared-helper-inline', 'src/app/nameFold.ts', "const escaped = text.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')\n", 1],
    ['shared-helper-inline', 'src/domain/chatToolApproval.ts', 'const keys = [...new Set(names.filter(Boolean))].sort(compareCodePoints)\n', 1],
    // N4 / R4c: a hand-written serial queue step, in the shape item 45 left and as the then it replaced.
    ['serial-queue-owner', 'electron/macShareQueue.ts', 'const result = (async () => {\n  try {\n    await chain\n  } catch {\n    // ignore\n  }\n  return job()\n})()\n', 1],
    ['serial-queue-owner', 'src/app/mountedVaultRuntimeBoot.ts', 'this.refreshChain = this.refreshChain.then(run, run)\n', 1],
    // The swallow-the-tail form, the wait on a swallowed tail, and the per-key tail read (READ-OPEN L1895).
    ['serial-queue-owner', 'electron/appSettingsStore.ts', 'queue = (async () => {\n  try {\n    await job\n  } catch {\n    // swallowed\n  }\n})()\n', 1],
    ['serial-queue-owner', 'src/platform/commitQueue.ts', 'await this._commitQueue\n  .catch(() => undefined)\ntry {\n  go()\n}\n', 1],
    ['serial-queue-owner', 'src/services/writeLocks.ts', 'await previous.catch(() => undefined)\nreturn write()\n', 1],
    ['serial-queue-owner', 'src/app/appendQueues.ts', 'const previousAppend = queues[transcriptId] ?? Promise.resolve()\n', 1],
    // Y13: a hand-rolled first-key eviction instead of boundedCache.
    ['bounded-cache-owner', 'src/services/chatMessageStore.ts', 'if (stores.size >= 8) stores.delete(stores.keys().next().value as string)\n', 1],
    // W14: a second registerPlugin of the same Capacitor plugin name. The first call is the registration.
    ['register-plugin-once', 'src/platform/extraNav.ts', "const bar = registerPlugin<PoutineNavBarPluginContract>('PoutineNavBar')\nconst again = registerPlugin<PoutineNavBarPluginContract>('PoutineNavBar')\n", 1],
  ])('rejects %s in %s and counts its hits', (id, path, text, hits) => {
    const result = scanTree({ [path]: text }, { [id]: {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain(`${id}: ${path} re-implements the concern (${hits} hit${hits === 1 ? '' : 's'})`)
  })

  it('rejects a second file that registers the same Capacitor plugin, and not one registration or a comment', () => {
    const duplicated = scanTree({
      'src/platform/capacitorPlatformApi.ts': "export const bar = registerPlugin<PoutineNavBarPluginContract>('PoutineNavBar')\n",
      'src/platform/iosNativeChrome.ts': "plugin: registerPlugin<PoutineNavBarPluginContract>('PoutineNavBar'),\n",
    }, {})
    expect(duplicated.status).not.toBe(0)
    expect(duplicated.output).toContain('register-plugin-once: src/platform/iosNativeChrome.ts re-implements the concern (1 hit)')
    expect(duplicated.output).not.toContain('register-plugin-once: src/platform/capacitorPlatformApi.ts')
    const once = scanTree({
      'src/platform/capacitorPlatformApi.ts': "export const bar = registerPlugin<PoutineNavBarPluginContract>('PoutineNavBar')\nexport const dialog = registerPlugin<PoutineDialogPluginContract>('PoutineDialog')\n// registerPlugin<PoutineNavBarPluginContract>('PoutineNavBar')\n",
      'src/learn/listening/listeningPlayerNative.ts': "const player = registerPlugin<PoutineListeningPlayerPluginContract>('PoutineListeningPlayer')\n",
    }, {})
    expect(once.status).toBe(0)
  })

  it('lets the reachability owners read the network signal and word a failed connection (V9/D2)', () => {
    const owners = {
      'src/platform/networkReachabilityFeed.ts': "const online = navigator.onLine\n",
      'electron/networkReachability.ts': 'return net.isOnline()\n',
      'swift/PoutineSyncCore/Sources/PoutineLanApple/NetworkReachability.swift': 'let pathMonitor = NWPathMonitor()\n',
      'src/domain/errorText/http.ts': "const serverUnreachablePrefix = 'Unable to connect to {server} at '\n",
    }
    expect(scanTree(owners, { 'network-error-owner': {} }).status).toBe(0)
  })

  it('allows a model-server spawn that passes idleTimeoutMs, and a non-model spawn inside the supervisor owner', () => {
    const present = "spawnSupervised('mlx-server', python, ['-m', 'mlx_lm.server'], { stdio: 'ignore', idleTimeoutMs: 600000 })\n"
    expect(scanTree({ 'electron/mlxServer.ts': present }, { 'supervised-spawn-owner': {} }).status).toBe(0)
    expect(scanTree({ 'electron/processSupervisor.ts': present }, { 'supervised-spawn-owner': {} }).status).toBe(0)
    expect(scanTree({ 'electron/processSupervisor.ts': 'spawn(file, args, { detached: true })\n' }, { 'supervised-spawn-owner': {} }).status).toBe(0)
  })

  it.each([
    // B6: a grid's own active descendant and arrows (no result list) and the owner's combobox ARIA.
    ['combobox-keys-owner', 'src/components/ActivityGrid.tsx', "<div role=\"grid\" aria-activedescendant={cell} />\nif (event.key === 'ArrowDown') down()\n"],
    ['combobox-keys-owner', 'src/components/comboboxKeys.ts', "const field = { role: 'combobox' }\nif (event.key === 'Home') first()\n"],
    ['shared-helper-declaration', 'src/domain/dateKeys.ts', 'export function pad2(value: number) {\n  return String(value).padStart(2, "0")\n}\n'],
    ['serial-queue-owner', 'src/services/objectAssetTrash.ts', 'void (async () => {\n  try {\n    await run\n  } catch {\n  }\n  return releaseTrashLock()\n})()\n'],
    ['serial-queue-owner', 'src/domain/keyedSerial.ts', 'const result = (async () => {\n  try {\n    await previous\n  } catch {\n  }\n  return step()\n})()\n'],
    ['shared-helper-declaration', 'src/domain/unknownText.ts', 'export function isRecord(value: unknown) { return true }\nexport function isFiniteNumber(value: unknown) { return true }\n'],
    ['component-install-owner', 'electron/components/pythonRuntime.ts', "await run('/usr/bin/tar', ['-xzf', file, '-C', dir])\n"],
    ['ollama-model-fetch-owner', 'electron/components/ollamaModels.ts', "await fetchWithTimeout(fetch, `${base}/api/create`, { method: 'POST', body })\n"],
    ['no-registry-hosts-outside-owner', 'electron/components/componentSources.ts', "export const hub = 'https://huggingface.co'\n"],
    ['component-pane-owner', 'src/app/useComponentsPane.ts', "await platformApi()?.componentsInstall?.([...ids])\n"],
    ['ollama-model-fetch-owner', 'src/services/ollamaModelManager.ts', "await fetchWithTimeout(fetch, `${base}/api/delete`, { method: 'DELETE' })\n"],
    ['rollback-conditional-write', 'src/services/chatVault.ts', 'async function rollbackAppendedChatFile(path: string, previous: string, seen: string) {\n  await writeVaultTextIfUnchanged(path, previous, contentRevision(seen))\n}\nasync function saveChat(path: string, text: string) {\n  await queueVaultTextWrite(path, text)\n}\n'],
    ['string-path-join', 'src/domain/vaultPathIdentity.ts', 'const a = `${root}/${rel}`\nconst c = path.split(\'/\').pop()\n'],
    ['toml-scalar-owner', 'src/domain/tomlReader.ts', 'export function tomlBasicString(value: string) {\n  return JSON.stringify(value)\n}\n'],
    ['toml-parse-owner', 'src/domain/tomlReader.ts', "import { parse } from 'smol-toml'\n"],
    ['toml-parse-owner', 'src/tests/kindBranchScan.ts', "import { parse as parseToml } from 'smol-toml'\n"],
    ['toml-parse-owner', 'scripts/generate-kinds.mjs', "import { parse as parseToml } from 'smol-toml'\n"],
    ['settings-patch-owner', 'src/services/appSettingsPatch.ts', 'await writer?.writeAppSettings?.(patch)\n'],
    ['seeded-prng-owner', 'src/domain/seededRandom.ts', `state = (state + ${mulberryStep}) >>> 0\n`],
    ['ci-no-silent-skip', 'src/test/skipPolicy.ts', `return ${rawSkip('describe')}\n`],
    ['ci-no-silent-skip', 'swift/PoutineGitCore/Sources/PoutineTestSkip/TestSkip.swift', `throw ${'XCT' + 'Skip'}(reason)\n`],
    ['ci-no-silent-skip', 'ios/App/App/AppUITests/AccessibilityAuditSupport.swift', `static func skip(_ reason: String) -> Error { ${'XCT' + 'Skip'}(reason) }\n`],
    ['restore-moves-leftovers', 'electron/gitRepoBackupStore.ts', 'async function restore(root: string) {\n  moveRestoreLeftovers(root, [])\n  await finishRestoreCheckout(root, [])\n}\nasync function recover(root: string) {\n  if (!(await recoverInterruptedGitDirSwap(root))) return\n  await finishRestoreCheckout(root, [])\n}\nasync function finishRestoreCheckout(root: string, paths: string[]) {}\n'],
    ['ollama-off-loopback', 'swift/PoutineSyncCore/Sources/PoutineLanApple/LanTcpSyncTransport.swift', 'let listener = try NWListener(using: parameters) // also serves the Ollama relay\n'],
    ['ollama-off-loopback', 'electron/clipServer.ts', 'createServer(handle).listen(port)\n'],
    ['diagnostic-excerpt', 'src/components/Editor.tsx', "function editorDiagnosticDetails(value: string) {\n  return { length: value.length, imageCount: 0 }\n}\nconst clip = { excerpt: selection }\n"],
    ['relay-import-verifies-device', 'swift/PoutineGitCore/Sources/PoutineGitCore/RemoteRelaySyncService.swift', '  private func runRound() async {\n    guard await verifyDeviceHead(peer) == .trusted else { return }\n    _ = await applyFetchedPeerBranch(peer, fetchedInto: staging)\n  }\n  private func applyFetchedPeerBranch(_ peer: Peer) async {\n  }\n'],
    ['extract-verifies-integrity', 'electron/gitRepoBackupStore.ts', "  async function extractVaultGitRepoArchive(root: string) {\n    await verifyArchiveIntegrity(path)\n    await verifyExtractedGitHistory(runGit, dir)\n  }\n"],
    ['vault-tracked-path-owner', 'swift/PoutineGitCore/Sources/PoutineGitCore/Guard.swift', '  func isSystemPath(_ path: String) -> Bool {\n    path.hasPrefix(".")\n  }\n'],
    ['project-parent-write', 'src/app/importPorts.ts', 'const mutations = createObjectMutationCoordinator({\n  currentObjectById: () => undefined,\n  ancestorIdsOf: readModelAncestorIdsOf(reader),\n})\n'],
    ['ascii-only-fold', 'src/domain/ids.ts', "const outside = /[^a-z0-9_]+/g\n"],
    ['ascii-only-fold', 'scripts/vendor-models.mjs', "const slug = repo.replace(/[^a-z0-9]+/g, '-')\n"],
    ['diagnostics-export-owner', 'src/services/runtimeDiagnostics.ts', "await api.writeFile(runtimeDiagnosticTailPath(root), content)\n"],
    ['query-embedding', 'src/services/semanticSearchService.ts', 'const [queryVector] = await embedOllamaTexts(model, [query], baseUrl)\n'],
    ['entitlements-per-binary', 'scripts/mac-sign.mjs', "export const HOST_ENTITLEMENTS = 'mac/Host/Poutine.entitlements'\n"],
    ['version-source', 'scripts/lib/versionSource.mjs', 'MARKETING_VERSION = 1.0\n<key>CFBundleShortVersionString</key>\n<string>1.0</string>\n'],
    ['entitlements-per-binary', 'mac/ShareExtension/Package.swift', 'exclude: ["PoutineShareExtension.entitlements"]\n'],
    ['read-unavailable-copy', 'src/services/readModel/readFailures.ts', "export const failed = \"The vault index couldn't answer.\"\n"],
    ['sql-in-list', 'src/services/readModel/sqlInList.ts', "export const placeholders = (values: unknown[]) => values.map(() => '?').join(', ')\n"],
    ['error-message-reason', 'src/domain/errorText/errorCore.ts', "const reason: string = error instanceof Error ? error.message : ''\n"],
    ['app-error-entry', 'src/services/vaultFileErrorMessage.ts', "showAppError({ path, message: errorMessageOr(error, fallback) })\n"],
    ['app-error-list', 'src/app/appNoticeStore.ts', "// the old setVaultErrors list\n"],
    ['electron-session-policy', 'electron/main.ts', "installBrowserSessionPolicy(session.fromPartition(browserSessionPartition), deps)\nconst win = new BrowserWindow({ title: 'Poutine', webPreferences: appWindowWebPreferences(join(dir, 'preload.cjs'), { isPackaged }) })\nconst view = new WebContentsView({ webPreferences: browserViewWebPreferences() })\ninstallAppSessionPolicy(session.defaultSession, origin)\nattachWindowCrashHandlers(win, deps)\n"],
    ['electron-session-policy', 'electron/fetchOnlySession.ts', "created ??= installFetchOnlySessionPolicy(session.fromPartition(partition, { cache: false }))\n"],
    ['electron-session-policy', 'electron/browserSessionPolicy.ts', "/** Installs the policy on the app window's session (session.defaultSession). */\n"],
    ['context-menu-owner', 'electron/contextMenu.ts', "contents.on('context-menu', (_event, params) => deps.show(template))\n"],
    ['window-crash-handlers', 'electron/main.ts', "const win = new BrowserWindow({ show: false, webPreferences: appWindowWebPreferences(preload, { isPackaged }) })\nattachWindowCrashHandlers(win, deps)\n"],
    ['reduced-motion-owner', 'src/styles/motion.css', '@media (prefers-reduced-motion: reduce) {\n  * { scroll-behavior: auto !important; }\n}\n'],
    ['smooth-scroll-unguarded', 'src/components/AssistantChat.tsx', 'messages.scrollTo({ top: 0, behavior: scrollBehavior() })\n'],
    ['swift-raw-write', 'swift/PoutineFileProtection/Sources/PoutineFileProtection/VaultFileAccess.swift', 'try data.write(to: url, options: .atomic)\n'],
    ['link-address', 'src/domain/objectReferenceLinks.ts', "export const objectReferenceUrlPrefix = 'poutine://object/'\n"],
    ['link-address', 'ios/PoutineMobileCore/Sources/PoutineCapture/CaptureObjectFiles.swift', 'let link = "poutine://object/\\(id)"\n'],
    ['id-kind-prefix', 'src/domain/objectReferenceLinks.ts', "if (normalized.startsWith('chat_')) return 'chat'\n"],
    ['link-address', 'src/domain/paperInk.ts', "// kept in prose: poutine://object/task_1\n"],
    ['id-kind-prefix', 'src/domain/paperInk.ts', "// if (id.startsWith('task_')) return id\n"],
    ['eval-view-set', 'src/domain/taskEvalNavTabs.ts', "export const taskEvalNavTabs = ['test-gen', 'pairs', 'eval', 'model-comparison'] as const\n"],
    ['live-table-insert', 'src/app/noteLiveTableCommand.ts', "case 'insert-view':\nrunInsertLiveTable()\nconst block = '```poutine-view'\n"],
    ['live-table-insert', 'src/components/MarkdownBodyEditor.tsx', "case 'insert-view': requestAppCommand('notes.insertLiveTable')\n"],
    ['note-diff-toggle', 'src/components/ObjectHistoryPanel.tsx', "setViewMode('source')\n"],
    ['floating-extract-flashcards', 'src/components/NoteObjectPanel.tsx', '<BottomSheet open={flashcardsOpen} title="Extract flashcards">\n<FlashcardExtractionSection sourceId={note.id} sourceText={() => bodyDraft} />\n</BottomSheet>\n'],
    ['floating-extract-flashcards', 'src/components/SourceObjectPanel.tsx', '<FlashcardExtractionSection sourceId={record.id} sourceText={() => record.readableText ?? \'\'} />\n'],
    ['floating-panel-actions', 'src/styles/phone-actions.css', 'body.native-ios-chrome .native-panel-overflow-anchor {\n  position: fixed;\n}\n.phone-action-overflow-menu {\n  position: absolute;\n}\n'],
    ['floating-panel-actions', 'src/styles/mobile-panel-overrides.css', '.app-shell[data-device-class="iphone"] .phone-title-row {\n  position: sticky;\n}\n'],
    ['floating-panel-actions', 'src/styles/markdown.css', '.mdxeditor-toolbar {\n  position: sticky;\n}\n'],
    ['floating-panel-actions', 'src/styles/messages.css', '.linked-object-toggle {\n  position: relative;\n}\n'],
    ['floating-panel-actions', 'src/styles/panels.css', '.shared-panel-header {\n  display: flex;\n}\n'],
    ['floating-panel-actions', 'src/styles/panels.css', '.workspace-panel-card > .panel-body .project-breadcrumb-field {\n  padding-inline-end: var(--panel-header-reserve);\n}\n'],
    ['view-cell-link', 'src/domain/viewCellLink.ts', "open(target, 'new-group')\n"],
    ['markdown-render-owner', 'src/components/MarkdownBodyEditorModel.ts', "const match = /^(#{1,6})\\s+(.+?)\\s*#*\\s*$/.exec(line)\n"],
    ['view-cell-format', 'src/components/PoutineViewBlock.tsx', '<tr key={group.key}><td>{group.label}</td></tr>\n<th>{viewColumnLabel(spec.kind, column)}</th>\n'],
    ['approval-sentinel', 'src/domain/chatToolApproval.ts', "const absentPreviewField = '\\u0000absent'\n"],
    ['nonce-store', 'swift/PoutineSyncCore/Sources/PoutineSyncCore/BluetoothTransportSupport.swift', 'case replayedNonce\n'],
    ['path-contain', 'mac/SandboxHelper/Sources/PoutineSandboxHelperCore/SandboxProfile.swift', 'path.hasPrefix(root + "/")\n'],
    ['path-contain', 'src/services/vaultFileBrowser.ts', 'if (normalizedPath.startsWith(rootPrefix)) return normalizedPath\n'],
    ['windowing-owner', 'src/components/useListWindow.ts', 'new ResizeObserver(update)\nhost.scrollTop\nhost.clientHeight\n'],
    ['windowing-owner', 'src/components/AssistantChat.tsx', 'element.scrollTop = 0\nconst height = element.clientHeight\n'],
  ])('allows %s in its owner (%s) and Ollama calls that fetch no model', (id, path, text) => {
    expect(scanTree({ [path]: text }, { [id]: {} }).status).toBe(0)
  })

  it('rejects a loopback short-circuit that would send a provider key without asking', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      writeFileSync(join(root, 'electron/relay.ts'), 'if (isStrictLoopbackUrl(url)) return true\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'provider-key-loopback': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/provider-key-loopback: electron\/relay\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a ps start-time read outside the kernel owner', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      const call = 'spawnSync' + "('ps', ['-o', 'lstart=', '-p', '1'])"
      writeFileSync(join(root, 'electron/listing.ts'), `${call}\n`)
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'process-start-ps': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/process-start-ps: electron\/listing\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a whole-system ps command listing', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      const flag = '-ax' + 'o'
      const columns = 'pid=,' + 'command='
      writeFileSync(join(root, 'electron/listing.ts'), `execFileSync('ps', ['${flag}', '${columns}'])\n`)
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'ps-whole-system-command': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/ps-whole-system-command: electron\/listing\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('allows a per-pid ps command query', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      const columns = 'pid=,' + 'command='
      writeFileSync(join(root, 'electron/listing.ts'), `execFileSync('ps', ['-o', '${columns}', '-p', '1'])\n`)
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'ps-whole-system-command': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.output).not.toMatch(/ps-whole-system-command:/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects spawning a package bin shim instead of its entry through process.execPath', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      writeFileSync(join(root, 'electron/spawner.test.ts'), `const jiti = join(repoRoot, '${['node_modules', '.bin', 'jiti'].join('/')}')\n`)
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'bin-shim-spawn': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/bin-shim-spawn: electron\/spawner\.test\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a person merge outside the manual merge owners (FR69: no unprompted auto-merge)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'src/app/orchestrators'), { recursive: true })
      mkdirSync(join(root, 'src/domain'), { recursive: true })
      writeFileSync(join(root, 'src/app/usePeopleAutoMerge.ts'), 'const survivor = mergePersonGroup(group, id)\nconst result = mergePeople({ people })\n')
      writeFileSync(join(root, 'src/domain/mergePeople.ts'), 'export function mergePeople() { return mergePersonGroup(sorted, id) }\n')
      writeFileSync(join(root, 'src/app/orchestrators/personOrchestrators.ts'), 'const result = mergePeople({ people })\n')
      writeFileSync(join(root, 'src/domain/personAutoMerge.ts'), 'export function mergePersonGroup(group, survivorId) {}\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'person-merge': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/person-merge: src\/app\/usePeopleAutoMerge\.ts/)
      expect(result.output).not.toMatch(/person-merge: src\/(domain|app\/orchestrators)\//)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a chat file delete outside the chat delete owner (D5: it would leave or wrongly delete attachments)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'src/app/orchestrators'), { recursive: true })
      mkdirSync(join(root, 'src/services'), { recursive: true })
      mkdirSync(join(root, 'src/components'), { recursive: true })
      writeFileSync(join(root, 'src/components/ChatMenu.tsx'), 'void deleteVaultChat(vaultPath, chatId)\n')
      writeFileSync(join(root, 'src/services/chatVault.ts'), 'export async function deleteVaultChat(root, id) {}\n')
      writeFileSync(join(root, 'src/app/orchestrators/chatDeleteOrchestrator.ts'), 'await (deps.deleteChatFiles ?? deleteVaultChat)(root, id)\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'chat-delete-owner': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/chat-delete-owner: src\/components\/ChatMenu\.tsx/)
      expect(result.output).not.toMatch(/chat-delete-owner: src\/(services|app\/orchestrators)\//)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an ad-hoc focus restore after a close outside the modal owner (KF3)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'src/components'), { recursive: true })
      writeFileSync(join(root, 'src/components/OverflowMenu.tsx'), "if (event.key !== 'Escape') return\nsetOpen(false)\nbuttonRef.current?.focus()\n")
      writeFileSync(join(root, 'src/components/modalLayer.ts'), 'onClose()\nfocusTarget(layer)?.focus()\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'focus-restore-owner': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/focus-restore-owner: src\/components\/OverflowMenu\.tsx/)
      expect(result.output).not.toMatch(/focus-restore-owner: src\/components\/modalLayer\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a consent settings key outside the consent owner (R21)', () => {
    const key = "'browser" + "HistoryToolConsent'"
    const result = scanTree({
      'src/components/BrowserHistoryToolSettings.tsx': `queueAppSettingsPatch({ [${key}]: true })\n`,
      'electron/main.ts': 'const host = settings["remoteEmbedding' + 'ConsentHost"]\n',
      'src/services/peopleDirectory.ts': 'writeAppSettingsEntry(consentSetting' + "Keys['people-directory'], vaultKey, [])\n",
      'tests/electron/people-directory.e2e.ts': '{ ...settings, peopleDirectory' + 'ConsentByVault: { vault: [origin] } }\n',
      'src/domain/consents.ts': `export const keys = [${key}]\n`,
      'src/services/consentStore.ts': 'queueAppSettingsPatch({ [consentSetting' + "Keys['browser-history']]: true })\n",
      'src/app/useConsents.ts': 'return useConsents().browserHistory\n',
    }, { 'consent-owner': {} })
    expect(result.status).not.toBe(0)
    for (const path of ['src/components/BrowserHistoryToolSettings.tsx', 'electron/main.ts', 'src/services/peopleDirectory.ts', 'tests/electron/people-directory.e2e.ts']) {
      expect(result.output).toContain(`consent-owner: ${path}`)
    }
    expect(result.output).not.toMatch(/consent-owner: (?:src\/domain\/consents|src\/services\/consentStore|src\/app\/useConsents)/)
  })

  it('rejects an OS permission request outside the permission owners (Z13)', () => {
    const media = 'navigator.mediaDevices.' + 'getUserMedia({ audio: true })\n'
    const record = 'AVAudioApplication.' + 'requestRecordPermission { granted in }\n'
    const result = scanTree({
      'src/app/useRecorder.ts': media,
      'src/components/useAlerts.ts': 'await Notification.' + 'requestPermission()\n',
      'ios/PoutinePlugins/Sources/PoutinePlugins/Scanner.swift': 'await AVCaptureDevice.' + 'requestAccess(for: .video)\n',
      'ios/PoutinePlugins/Sources/PoutinePlugins/Speech.swift': 'SFSpeechRecognizer.' + 'requestAuthorization { status in }\n',
      'ios/PoutinePlugins/Sources/PoutinePlugins/Home.swift': 'manager.' + 'requestWhenInUseAuthorization()\n',
      'src/platform/permissionRequests.ts': media,
      'ios/PoutineMobileCore/Sources/PoutineMobileCore/PermissionRequests.swift': record,
      'ios/WatchQuickCapture/WatchAudioRecorder.swift': record,
      'src/app/recordingStartGate.ts': 'const stream = await openStream()\n',
    }, { 'permission-owner': {} })
    expect(result.status).not.toBe(0)
    for (const path of ['src/app/useRecorder.ts', 'src/components/useAlerts.ts', 'ios/PoutinePlugins/Sources/PoutinePlugins/Scanner.swift', 'ios/PoutinePlugins/Sources/PoutinePlugins/Speech.swift', 'ios/PoutinePlugins/Sources/PoutinePlugins/Home.swift']) {
      expect(result.output).toContain(`permission-owner: ${path}`)
    }
    expect(result.output).not.toMatch(/permission-owner: (?:src\/platform\/permissionRequests|ios\/PoutineMobileCore\/Sources\/PoutineMobileCore\/PermissionRequests|ios\/WatchQuickCapture|src\/app\/recordingStartGate)/)
  })

  it('rejects a Capacitor haptics import outside the haptics owner', () => {
    const plugin = "void import('@capacitor/haptics')\n"
    const result = scanTree({
      'src/learn/feedback/haptics.ts': plugin,
      'src/platform/haptics.ts': plugin,
      'ios/App/App/CapApp-SPM/Package.swift': '.package(name: "CapacitorHaptics", path: "../../../../node_modules/@capacitor/haptics"),\n',
    }, { 'haptics-owner': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('haptics-owner: src/learn/feedback/haptics.ts')
    expect(result.output).not.toContain('haptics-owner: src/platform/haptics.ts')
    expect(result.output).not.toContain('haptics-owner: ios/App/App/CapApp-SPM/Package.swift')
  })

  it('rejects a :hover style outside @media (hover: hover) (Y16)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'src/styles'), { recursive: true })
      writeFileSync(join(root, 'src/styles/rows.css'), '.row:hover { background: red; }\n')
      writeFileSync(join(root, 'src/styles/guarded.css'), '@media (hover: hover) {\n  .row:hover { background: red; }\n}\n/* .note:hover */\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'hover-guard': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/hover-guard: src\/styles\/rows\.css/)
      expect(result.output).not.toMatch(/hover-guard: src\/styles\/guarded\.css/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a second extension-to-MIME table outside mediaTypes.ts (C7)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'src/components'), { recursive: true })
      mkdirSync(join(root, 'src/domain'), { recursive: true })
      writeFileSync(join(root, 'src/components/Table.ts'), "const types = { '.heic': 'image/heic' }\n")
      writeFileSync(join(root, 'src/components/Guess.ts'), 'const extension = imageExtensionFromMime(blob.type)\n')
      writeFileSync(join(root, 'src/components/Blob.ts'), "const blob = new Blob([bytes], { type: 'image/png' })\n")
      writeFileSync(join(root, 'src/domain/mediaTypes.ts'), "const table = { png: 'image/png' }\n")
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'media-type-table': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/media-type-table: src\/components\/Table\.ts/)
      expect(result.output).toMatch(/media-type-table: src\/components\/Guess\.ts/)
      expect(result.output).not.toMatch(/media-type-table: src\/(components\/Blob\.ts|domain\/mediaTypes\.ts)/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a user file read outside the intake owner (C6/R18: size and type are checked before any read)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'src/components'), { recursive: true })
      mkdirSync(join(root, 'src/domain'), { recursive: true })
      writeFileSync(join(root, 'src/components/Paste.tsx'), 'const reader = new FileReader()\nreader.readAsDataURL(file)\n')
      writeFileSync(join(root, 'src/components/Drop.tsx'), 'const bytes = new Uint8Array(await droppedFile.arrayBuffer())\n')
      writeFileSync(join(root, 'src/components/Audio.tsx'), 'const bytes = new Uint8Array(await blob.arrayBuffer())\n')
      writeFileSync(join(root, 'src/domain/fileIntake.ts'), 'const reader = new FileReader()\nawait file.arrayBuffer()\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'file-intake-cap': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/file-intake-cap: src\/components\/Paste\.tsx/)
      expect(result.output).toMatch(/file-intake-cap: src\/components\/Drop\.tsx/)
      expect(result.output).not.toMatch(/file-intake-cap: src\/(components\/Audio\.tsx|domain\/fileIntake\.ts)/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a note-asset copy outside its owner (FR81: clones and merges copy through noteAssetCopy.ts)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'src/app'), { recursive: true })
      writeFileSync(join(root, 'src/app/cloneImages.ts'), 'await api.writeBinaryFile(`${root}/note/assets/${cloneId}/${name}`, bytes)\n')
      writeFileSync(join(root, 'src/app/pasteImages.ts'), 'await api?.moveFile?.(from, `${root}/note/assets/${id}/${name}`)\n')
      writeFileSync(join(root, 'src/app/noteAssetCopy.ts'), 'await coordinator.writeVaultFile(vaultPath, noteAssetPath(vaultPath, id, name), bytes)\n')
      writeFileSync(join(root, 'src/app/attachments.ts'), 'await api.writeBinaryFile(`${root}/assets/attachments/${id}/${name}`, bytes)\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'note-asset-copy': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/note-asset-copy: src\/app\/cloneImages\.ts/)
      expect(result.output).toMatch(/note-asset-copy: src\/app\/pasteImages\.ts/)
      expect(result.output).not.toMatch(/note-asset-copy: src\/app\/(noteAssetCopy|attachments)\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a sync merge entry, a LAN dial or a vault open that skips the vault-format gate (Y1, IN10)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'swift/Core'), { recursive: true })
      writeFileSync(join(root, 'swift/Core/Unguarded.swift'), [
        'actor Driver {',
        '  public func merge(repoPath: URL, branch: String) async throws -> GitMergeResult {',
        '    try check(git_merge_commits(&index, repo, a, b, &options), "merge")',
        '  }',
        '',
        '  func handleResolvedAdvertisement(_ advertisement: Advertisement, endpoint: NWEndpoint) {',
        '    transport.setEndpoint(endpoint, for: advertisement.deviceId)',
        '  }',
        '}',
      ].join('\n'))
      writeFileSync(join(root, 'swift/Core/Guarded.swift'), [
        'actor Driver {',
        '  public func merge(repoPath: URL, branch: String) async throws -> GitMergeResult {',
        '    try VaultFormatGate.checkMerge(localMarker: nil, incomingMarker: incoming)',
        '    try check(git_merge_commits(&index, repo, a, b, &options), "merge")',
        '  }',
        '',
        '  func handleResolvedAdvertisement(_ advertisement: Advertisement, endpoint: NWEndpoint) {',
        '    if VaultFormatGate.lanProtocolRefusal(peer: advertisement.protocolVersion, peerName: name) != nil { return }',
        '    transport.setEndpoint(endpoint, for: advertisement.deviceId)',
        '  }',
        '',
        '  public func merge(repoPath: URL, branch: String) async throws -> GitMergeResult {',
        '    throw Unavailable()',
        '  }',
        '}',
      ].join('\n'))
      // IN10: the desktop watch handler mounts without the open gate; the plugin's mount runs it.
      mkdirSync(join(root, 'electron'), { recursive: true })
      writeFileSync(join(root, 'electron/main.ts'), ["ipcMain.handle('vault:watch', async () => mount(root))", "ipcMain.handle('vault:unwatch', async () => openVaultFormat(root, queue))"].join('\n'))
      writeFileSync(join(root, 'electron/vaultIpc.ts'), ["ipc.handle('vault:watch', async () => mount(root))", "ipc.handle('vault:unwatch', async () => openVaultFormat(root, queue))"].join('\n'))
      writeFileSync(join(root, 'swift/Core/Plugin.swift'), ['  @objc func mountVault(_ call: CAPPluginCall) {', '    let readOnly = try await MobileVaultFormatOpen.open(root: root)', '  }'].join('\n'))
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'vault-format-gate': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/vault-format-gate: swift\/Core\/Unguarded\.swift re-implements the concern \(2 hits\)/)
      expect(result.output).not.toMatch(/vault-format-gate: swift\/Core\/Guarded\.swift/)
      expect(result.output).toMatch(/vault-format-gate: electron\/main\.ts re-implements the concern \(1 hit\)/)
      expect(result.output).toMatch(/vault-format-gate: electron\/vaultIpc\.ts re-implements the concern \(1 hit\)/)
      expect(result.output).not.toMatch(/vault-format-gate: swift\/Core\/Plugin\.swift/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })


  it('rejects a timer-driven save outside the debounced-save owner (D#1)', () => {
    const save = 'const timer = setTimeout(() => { void saveNotebook(markdown) }, 800)\n'
    const result = scanTree({ 'src/learn/Tab.tsx': save, 'src/app/pendingSaves.ts': save, 'electron/main.ts': save, 'src/app/rerun.ts': 'setTimeout(() => { onRun(code) }, 150)\n' }, { 'debounced-save': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/debounced-save: src\/learn\/Tab\.tsx/)
    expect(result.output).not.toMatch(/debounced-save: (?:src\/app\/pendingSaves|electron\/main|src\/app\/rerun)/)
  })

  it('rejects pruning a vault log outside the retention owner (PV7)', () => {
    const prune = "await rm(join(root, '.poutine/logs', name))\nawait writeFileAtomic(join(root, agentRunLogRelativePath), kept)\n"
    const result = scanTree({
      'electron/main.ts': prune,
      'electron/vaultLogRetention.ts': prune,
      'electron/agentRunServices.ts': "await appendFile(join(root, agentRunLogRelativePath), line)\nawait rm(holdPath, { force: true })\n",
    }, { 'vault-log-retention': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/vault-log-retention: electron\/main\.ts/)
    expect(result.output).not.toMatch(/vault-log-retention: electron\/(?:vaultLogRetention|agentRunServices)\.ts/)
  })

  it('rejects a backup that drains git outside the flush owner', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      writeFileSync(join(root, 'electron/again.ts'), 'await flushAllWorkspaceGitCommits()\n')
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'vault-flush': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/vault-flush: electron\/again\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a vault folder copy that does not hold the repo write lock (SY12)', () => {
    const copy = "await copyFilteredTree(from, to, keep)\n"
    const locked = "return withRepoWriteLock(from, () => copyFilteredTree(from, to, keep))\n"
    const result = scanTree({ 'electron/bare.ts': copy, 'electron/locked.ts': locked, 'electron/atomicWrite.ts': 'export async function copyFilteredTree(source) {}\n' }, { 'vault-copy-holds-repo-lock': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/vault-copy-holds-repo-lock: electron\/bare\.ts/)
    expect(result.output).not.toMatch(/vault-copy-holds-repo-lock: electron\/(?:locked|atomicWrite)\.ts/)
  })

  it('does not treat a File menu command id as a vault copy', () => {
    const menu = "commandMenuItem('file.backupVault')\nipcMain.handle('app:backupVaultGitRepo', async () => ({ ok: true }))\nsender.send('app:backupVaultProgress', progress)\n"
    const copy = "ipcMain.handle('app:backupVault', async () => ({ ok: true }))\n"
    const filter = 'return isVaultBackupCopiedPath(relative)\n'
    const result = scanTree({
      'electron/applicationMenu.ts': menu,
      'electron/main.ts': copy,
      'src/app/commandDefinitions.ts': "makeCommandDefinition('file.backupVault', 'Back Up Vault…', 'File')\n",
      'electron/other.ts': filter,
    }, { 'vault-backup-copy': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/vault-backup-copy: electron\/main\.ts/)
    expect(result.output).toMatch(/vault-backup-copy: electron\/other\.ts/)
    expect(result.output).not.toMatch(/vault-backup-copy: electron\/applicationMenu/)
    expect(result.output).not.toMatch(/vault-backup-copy: src\/app\/commandDefinitions/)
    const commandOnly = scanTree({ 'electron/applicationMenu.ts': menu }, { 'vault-backup-copy': {} })
    expect(commandOnly.status).toBe(0)
  })

  it('rejects a second HTTP error class and a second Retry-After reader, not the owners (UI-2)', () => {
    const result = scanTree({
      'src/services/fetcher.ts': "class FetchFailedError extends Error {}\nconst wait = parseRetryAfterMs(res.headers.get('retry-after'))\n",
      'electron/relay.ts': "const hint = headers['retry-after']\n",
      'src/domain/httpRetry.ts': "const wait = parseRetryAfterMs(x)\n",
      'src/test/mockTracker/server.ts': "send(429, {}, { 'retry-after': '1' })\n",
    }, { 'http-client-owner': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('http-client-owner: src/services/fetcher.ts')
    expect(result.output).toContain('http-client-owner: electron/relay.ts')
    expect(result.output).not.toMatch(/http-client-owner: src\/domain\/httpRetry/)
    expect(result.output).not.toMatch(/http-client-owner: src\/test\/mockTracker/)
  })

  it('rejects a retry wait in a test helper, and not a numeric power (C10)', () => {
    const result = scanTree({
      'src/test/retry.ts': 'const delay = 2 ** attempt\nconst linear = base * (attempt + 1)\n',
      'electron/testFixtures/retry.ts': 'const delay = 2 ** (attempt)\n',
      'src/test/vaultRoundTripCorpus.ts': 'const max = 2 ** 53 - 1\n',
      'src/domain/backoff.ts': 'export const exponential = (attempt: number) => 2 ** attempt\n',
    }, { 'backoff-owner': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('backoff-owner: src/test/retry.ts')
    expect(result.output).toContain('backoff-owner: electron/testFixtures/retry.ts')
    expect(result.output).not.toMatch(/backoff-owner: src\/test\/vaultRoundTripCorpus/)
    expect(result.output).not.toMatch(/backoff-owner: src\/domain\/backoff/)
  })

  it('rejects a Promise.race against a timer, deadline or abort outside the owners, and not a worker-pool race (55b)', () => {
    const result = scanTree({
      'electron/hang.ts': 'await Promise.race([work, new Promise((r) => setTimeout(r, 5))])\n',
      'electron/spread.ts': 'await Promise.race([\n  pending,\n  timedOut,\n])\n',
      'electron/appShutdown.ts': 'await Promise.race([run, deadlineReached])\n',
      'src/services/pool.ts': 'await Promise.race(inFlight.values())\n',
    }, { 'hand-rolled-abort': {} })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('hand-rolled-abort: electron/hang.ts')
    expect(result.output).toContain('hand-rolled-abort: electron/spread.ts')
    expect(result.output).not.toMatch(/hand-rolled-abort: electron\/appShutdown/)
    expect(result.output).not.toMatch(/hand-rolled-abort: src\/services\/pool/)
  })

  it('rejects a folder copy of a vault', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      writeFileSync(join(root, 'electron/copy.ts'), "ipcMain.handle('app:backupVault', async () => ({ ok: true }))\n")
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'vault-backup-copy': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/vault-backup-copy: electron\/copy\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a raw filesystem write or folder create outside the owners (SE2: no vault folder re-created by a recursive mkdir)', () => {
    const root = temp.make('poutine-concern-')
    try {
      mkdirSync(join(root, 'electron'))
      writeFileSync(join(root, 'electron/raw.ts'), "import { unlinkSync, writeSync } from 'node:fs'\nwriteSync(fd, bytes)\nunlinkSync(path)\n")
      // CH1: every other fs mutation counts too; an open for reading does not.
      writeFileSync(join(root, 'electron/rawMeta.ts'), "import { constants } from 'node:fs'\nsymlinkSync(a, b)\nchmodSync(p, 0o600)\nutimesSync(p, t, t)\ncpSync(a, b)\ntruncateSync(p)\ncreateWriteStream(p)\nopenSync(p, 'w')\nopenSync(p, constants.O_RDWR)\nopenSync(p, 'r')\nrmdirSync(p)\nlinkSync(a, b)\nwritevSync(fd, bufs)\n")
      writeFileSync(join(root, 'electron/rawDynamic.ts'), "const fs = await import('node:fs/promises')\nawait fs.rm(path)\n")
      writeFileSync(join(root, 'electron/rawBare.ts'), "import { rm } from 'fs/promises'\nawait rm(path)\n")
      writeFileSync(join(root, 'electron/vaultQueueApply.ts'), "import { mkdir } from 'node:fs/promises'\nawait mkdir(dirname(path), { recursive: true })\n")
      writeFileSync(join(root, 'electron/vaultCreate.ts'), "import { mkdir } from 'node:fs/promises'\nawait mkdir(path, { recursive: true })\n")
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: { 'vault-fs-raw': {}, 'dir-create': {} } }))
      const result = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(result.status).not.toBe(0)
      expect(result.output).toMatch(/vault-fs-raw: electron\/raw\.ts/)
      expect(result.output).toMatch(/vault-fs-raw: electron\/rawMeta\.ts re-implements the concern \(11 hits\)/)
      expect(result.output).toMatch(/vault-fs-raw: electron\/rawDynamic\.ts/)
      expect(result.output).toMatch(/vault-fs-raw: electron\/rawBare\.ts/)
      expect(result.output).toMatch(/dir-create: electron\/vaultQueueApply\.ts/)
      expect(result.output).not.toMatch(/dir-create: electron\/vaultCreate\.ts/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an unlisted write-path swallowed catch and a stale cleanup entry', () => {
    const files = {
      'src/services/example.ts': [
        'export async function wipe(api: { deleteFile(p: string): Promise<unknown> }) {',
        "  await api.deleteFile('x').catch(() => undefined)",
        '}',
        '',
      ].join('\n'),
    }
    const hidden = scanTree(files, {})
    expect(hidden.status).not.toBe(0)
    expect(hidden.output).toMatch(/swallowed-catch-cleanup: src\/services\/example\.ts:2 swallows a write-path call/)

    const listed = scanTree(files, {
      'swallowed-catch-cleanup': { 'src/services/example.ts': [{ match: "await api.deleteFile('x')", why: 'Fixture cleanup.' }] },
    })
    expect(listed.status).toBe(0)

    const stale = scanTree({ 'src/services/example.ts': 'export const x = 1\n' }, {
      'swallowed-catch-cleanup': { 'src/services/example.ts': [{ match: "await api.deleteFile('x')", why: 'Fixture cleanup.' }] },
    })
    expect(stale.status).not.toBe(0)
    expect(stale.output).toMatch(/covers 0 site/)

    const readPath = scanTree({
      'src/services/example.ts': "export async function load(api: { getFile(p: string): Promise<unknown> }) {\n  await api.getFile('x').catch(() => undefined)\n}\n",
    }, {})
    expect(readPath.status).toBe(0)
  })

  it.each(['removePathSync', 'removeTreeSync'])('rejects a swallowed catch around %s', (callee) => {
    const result = scanTree({
      'electron/example.ts': `export function wipe(path: string) {\n  try { ${callee}(path) } catch {\n    // ignored\n  }\n}\n`,
    }, {})
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/swallowed-catch-cleanup: electron\/example\.ts:\d+ swallows a write-path call/)
  })

  it('matches only an empty catch, including comments, and rejects a body', () => {
    expect(isEmptyCatch(' catch { }')).toBe(true)
    expect(isEmptyCatch('catch (error) {\n  // ignored\n}')).toBe(true)
    expect(isEmptyCatch('catch (error) { /* note */ }')).toBe(true)
    expect(isEmptyCatch('catch (error) { report(error) }')).toBe(false)
    expect(isEmptyCatch('catch {' + '/*'.repeat(4000))).toBe(false)
  })

  it('rejects a write-path catch that answers a literal or sits in an empty try/catch (SEC-R9)', () => {
    const api = 'api: { deleteFile(p: string): Promise<unknown> }'
    for (const handler of ['null', 'false', '[]', 'true', "''"]) {
      const result = scanTree({
        'src/services/example.ts': `export async function wipe(${api}) {\n  await api.deleteFile('x').catch(() => ${handler})\n}\n`,
      }, {})
      expect(result.status, handler).not.toBe(0)
      expect(result.output, handler).toMatch(/swallowed-catch-cleanup: src\/services\/example\.ts:2 swallows a write-path call/)
    }
    const empty = scanTree({
      'src/services/example.ts': `export async function wipe(${api}) {\n  try {\n    await api.deleteFile('x')\n  } catch {\n    // ignored\n  }\n}\n`,
    }, {})
    expect(empty.status).not.toBe(0)
    expect(empty.output).toMatch(/swallowed-catch-cleanup: src\/services\/example\.ts:2 swallows a write-path call/)

    const reported = scanTree({
      'src/services/example.ts': `export async function wipe(${api}) {\n  try {\n    await api.deleteFile('x')\n  } catch (error) {\n    report(error)\n  }\n}\n`,
    }, {})
    expect(reported.status).toBe(0)
  })

  it('rejects a hand-kept or unanchored vault gitignore', () => {
    const root = temp.make('poutine-gitignore-')
    try {
      mkdirSync(join(root, 'shared'), { recursive: true })
      writeFileSync(join(root, 'allowlist.json'), JSON.stringify({ checks: {} }))
      writeFileSync(join(root, 'shared/vault-git-exclusions.json'), JSON.stringify(['cache', '**/.gitattributes']))
      writeFileSync(join(root, 'shared/vault-gitignore.json'), JSON.stringify(['cache/', '.gitattributes']))
      const handKept = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(handKept.status).not.toBe(0)
      expect(handKept.output).toMatch(/vault-gitignore-source:.*cache\/ matches at any depth/)

      rmSync(join(root, 'shared/vault-gitignore.json'))
      mkdirSync(join(root, 'swift/PoutineGitCore/Sources/PoutineGitCore'), { recursive: true })
      writeFileSync(join(root, 'swift/PoutineGitCore/Sources/PoutineGitCore/VaultGitignore.generated.swift'), [
        'public enum VaultGitignore {',
        '  public static let canonicalLines: [String] = [',
        '    "cache/",',
        '    ".gitattributes",',
        '  ]',
        '}',
        '',
      ].join('\n'))
      const bare = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(bare.status).not.toBe(0)
      expect(bare.output).toMatch(/cache\/ is not root-anchored/)

      const derived = vaultGitignoreLinesFromExclusions(['cache', '**/.gitattributes'])
      writeFileSync(join(root, 'swift/PoutineGitCore/Sources/PoutineGitCore/VaultGitignore.generated.swift'), [
        'public enum VaultGitignore {',
        '  public static let canonicalLines: [String] = [',
        ...derived.map((line) => `    ${JSON.stringify(line)},`),
        '  ]',
        '}',
        '',
      ].join('\n'))
      const derivedOk = run(['--root', root, '--allowlist', join(root, 'allowlist.json')])
      expect(derivedOk.status).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('dependency-min-versions and install-scripts-allowlist (C2, DL2, SC7)', () => {
  const bundle = 'swift/PoutineIndexCore/Sources/PoutineIndexEngine/PoutineIndexBundle.generated.swift'
  const header = 'swift/Clibgit2/deps/zlib/zlib.h'
  const resolved = 'ios/PoutinePlugins/Package.resolved'
  const checks = {
    'dependency-min-versions': {
      rows: [
        { source: 'npm', name: 'electron', min: '44.0.0' },
        { source: 'npm', name: 'brace-expansion', min: ['1.1.21', '5.0.12'] },
        { source: 'swiftPin', name: 'capacitor-swift-pm', min: '8.5.3' },
        { source: 'bundle', name: 'smol-toml', file: bundle, min: '1.9.1' },
        { name: 'zlib', file: header, define: 'ZLIB_VERSION', min: '1.3.1' },
      ],
    },
    'install-scripts-allowlist': { allowed: ['esbuild', 'koffi'], count: 2 },
  }
  const lockPackages = {
    'node_modules/electron': { version: '44.9.3' },
    'node_modules/brace-expansion': { version: '5.0.12' },
    'node_modules/glob/node_modules/brace-expansion': { version: '1.1.21' },
    'node_modules/esbuild': { version: '0.28.1', hasInstallScript: true },
    'node_modules/koffi': { version: '3.2.1', hasInstallScript: true },
  }
  const passingTree = (): Record<string, string> => ({
    'package.json': JSON.stringify({ devDependencies: { electron: '44.9.3' } }),
    'package-lock.json': JSON.stringify({ packages: lockPackages }),
    [resolved]: JSON.stringify({ pins: [{ identity: 'capacitor-swift-pm', state: { version: '8.5.3' } }] }),
    [bundle]: 'enum B {\n  static let source = #"""\n// Bundled npm packages: smol-toml@1.9.1, yaml@2.8.0\n"""#\n}\n',
    [header]: '#define ZLIB_VERSION "1.3.1"\n',
  })

  const checkTree = (files: Record<string, string>) => scanTree(files, checks)

  it('passes a tree at every floor', () => {
    const result = checkTree(passingTree())
    expect(result.output).not.toMatch(/dependency-min-versions:|install-scripts-allowlist:/)
    expect(result.status).toBe(0)
  })

  it.each([
    ['a lockfile copy below its floor', 'package-lock.json', JSON.stringify({ packages: { ...lockPackages, 'node_modules/electron': { version: '42.11.18' } } }), /electron in package-lock.json \(node_modules\/electron\) is 42\.11\.18, below 44\.0\.0/],
    ['a copy below the floor of its own major', 'package-lock.json', JSON.stringify({ packages: { ...lockPackages, 'node_modules/glob/node_modules/brace-expansion': { version: '1.1.20' } } }), /brace-expansion .* is 1\.1\.20, below 1\.1\.21/],
    ['a copy on a major with no floor, below the highest', 'package-lock.json', JSON.stringify({ packages: { ...lockPackages, 'node_modules/brace-expansion': { version: '3.0.1' } } }), /brace-expansion .* is 3\.0\.1, below 5\.0\.12/],
    ['a package.json declaration below its floor', 'package.json', JSON.stringify({ devDependencies: { electron: '^42.11.18' } }), /electron in package\.json devDependencies is 42\.11\.18, below 44\.0\.0/],
    ['a Swift pin below its floor', resolved, JSON.stringify({ pins: [{ identity: 'capacitor-swift-pm', state: { version: '8.3.4' } }] }), /capacitor-swift-pm in ios\/PoutinePlugins\/Package\.resolved is 8\.3\.4, below 8\.5\.3/],
    ['a row that matches no Swift pin', resolved, JSON.stringify({ pins: [] }), /capacitor-swift-pm is in no Package\.resolved/],
    ['a bundle built from an old copy', bundle, '// Bundled npm packages: smol-toml@1.6.1\n', /smol-toml in .*PoutineIndexBundle\.generated\.swift is 1\.6\.1, below 1\.9\.1; upgrade and regenerate/],
    ['a bundle without its package line', bundle, 'enum B {}\n', /Bundled npm packages:" line is missing/],
    ['a vendored define below its floor', header, '#define ZLIB_VERSION "1.2.11"\n', /zlib: #define ZLIB_VERSION in swift\/Clibgit2\/deps\/zlib\/zlib\.h is 1\.2\.11, below 1\.3\.1/],
    ['a vendored define that is gone', header, '/* no version */\n', /zlib: #define ZLIB_VERSION in .* is missing/],
    ['an install script outside the allowlist', 'package-lock.json', JSON.stringify({ packages: { ...lockPackages, 'node_modules/evil': { version: '1.0.0', hasInstallScript: true } } }), /node_modules\/evil runs an install script and is not in the allowlist[\s\S]*3 lockfile entries run install scripts, above the pinned 2/],
  ])('rejects %s', (_name, file, text, expected) => {
    const result = checkTree({ ...passingTree(), [file]: text })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(expected)
  })
})

// DL1 (14b): the vendored C rows, as define rows of the one rows table (14a's shape).
describe('dependency-min-versions vendored C defines (C2, DL1)', () => {
  const zlibHeader = 'swift/PoutineGitCore/Sources/Clibgit2/deps/zlib/zlib.h'
  const libgit2Version = 'swift/PoutineGitCore/Sources/Clibgit2/include/git2/version.h'
  const rows = (concernAllowlist.checks['dependency-min-versions'].rows as Array<{ source?: string }>).filter((row) => row.source === 'define')

  /** Runs the check on a tree of only `files`, with the committed define rows alone. */
  const checkDefines = (files: Record<string, string>) =>
    scanTreeWith(files, { checks: { 'dependency-min-versions': { rows } } })

  /** Headers shaped like the vendored ones (the gate's own run checks the real files). */
  const shipped = (): Record<string, string> => ({
    [zlibHeader]: '#ifndef ZLIB_H\n#define ZLIB_H\n#include "zconf.h"\n#define ZLIB_VERSION "1.3.2"\n#define ZLIB_VERNUM 0x1320\n',
    [libgit2Version]: '#ifndef INCLUDE_git_version_h__\n#define LIBGIT2_VERSION "1.9.7"\n#define LIBGIT2_VERSION_MAJOR 1\n',
  })

  it('pins the vendored zlib at 1.3.2 and libgit2 at 1.9.7, and headers at those versions pass', () => {
    expect(rows).toEqual(expect.arrayContaining([
      { source: 'define', name: 'zlib', file: zlibHeader, define: 'ZLIB_VERSION', min: '1.3.2' },
      { source: 'define', name: 'libgit2', file: libgit2Version, define: 'LIBGIT2_VERSION', min: '1.9.7' },
    ]))
    const result = checkDefines(shipped())
    expect(result.output).not.toMatch(/dependency-min-versions:/)
    expect(result.status).toBe(0)
  })

  it.each([
    ['zlib 1.2.11', zlibHeader, /#define ZLIB_VERSION "[\d.]+"/u, '#define ZLIB_VERSION "1.2.11"', /zlib: #define ZLIB_VERSION in .*zlib\.h/u],
    ['zlib 1.3.1', zlibHeader, /#define ZLIB_VERSION "[\d.]+"/u, '#define ZLIB_VERSION "1.3.1"', /zlib: #define ZLIB_VERSION in .*zlib\.h/u],
    ['libgit2 1.9.5', libgit2Version, /#define LIBGIT2_VERSION "[\d.]+"/u, '#define LIBGIT2_VERSION "1.9.5"', /libgit2: #define LIBGIT2_VERSION in .*version\.h/u],
    ['libgit2 1.3.0', libgit2Version, /#define LIBGIT2_VERSION "[\d.]+"/u, '#define LIBGIT2_VERSION "1.3.0"', /libgit2: #define LIBGIT2_VERSION in .*version\.h/u],
    ['no libgit2 version', libgit2Version, /#define LIBGIT2_VERSION "[\d.]+"/u, '', /libgit2: #define LIBGIT2_VERSION in .*version\.h is missing/u],
  ])('fails on %s', (_name, file, from, to, message) => {
    const files = shipped()
    expect(files[file]).toMatch(from)
    files[file] = at(files, file).replace(from, to)
    const result = checkDefines(files)
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(message)
  })
})

describe('error-class-consumed (W6b)', () => {
  const declare = (name: string, base = 'Error', body = '') => `export class ${name} extends ${base} {\n${body}  constructor(message: string) {\n    super(message)\n  }\n}\n`

  it('fails an error class only thrown, or told apart only in a test', () => {
    const result = scanTree({
      'src/a.ts': `${declare('OnlyThrownError')}export function f() {\n  throw new OnlyThrownError('x')\n}\n`,
      'src/a.test.ts': "import { OnlyThrownError } from './a'\nexpect(error instanceof OnlyThrownError).toBe(true)\n",
    }, {})
    expect(result.status).toBe(1)
    expect(result.output).toContain('error-class-consumed: src/a.ts:1 OnlyThrownError is only thrown')
  })

  it('passes a class a script checks instanceof, and one that carries a code (own or inherited)', () => {
    const result = scanTree({
      'src/told.ts': declare('ToldApartError'),
      'scripts/build.mjs': "if (error instanceof ToldApartError) process.exit(1)\n",
      'src/coded.ts': `${declare('CodedFailure', 'Error', "  readonly code: 'busy' = 'busy'\n")}${declare('BusyError', 'CodedFailure')}`,
    }, {})
    expect(result.output).not.toContain('error-class-consumed:')
    expect(result.status).toBe(0)
  })
})

describe('retired-names', () => {
  const page = 'pag' + 'e'
  const pages = `${page}s`
  const pagePrefix = `${page}_`
  const schedule = 'sched' + 'ule'
  const schedulePrefix = `${schedule}_`
  const pageStem = 'P' + 'age'
  const scheduleStem = 'S' + 'chedule'
  const digital = 'Digital' + pageStem
  const kindRoles = ['Object', 'Record', 'Editor', 'Orchestrator', 'Draft', 'Dock', 'Panel', 'Ink', 'Row', 'List', 'Linked', 'Prompt', 'Runner', 'Kind', 'Summary', 'Create', 'Creation', 'Saved', 'Conflict']
  const retiredNames = {
    path: [pages, schedule],
    prefix: [pagePrefix, schedulePrefix, `poutine.${page}`, `${page}.kind.toml`, `${schedule}.kind.toml`],
    ordinary: [`${page}_content`, `${page}_size`, `${page}_count`, `${page}_offset`, `${page}_start`],
    stem: [
      { text: page, roles: kindRoles },
      { text: pageStem, roles: kindRoles },
      { text: schedule, roles: [...kindRoles, 'Id'] },
      { text: scheduleStem, roles: [...kindRoles, 'Id'] },
      { text: digital, roles: [] },
      { text: 'Poutine' + pageStem, roles: [] },
      { text: 'Freeform' + pageStem, roles: [] },
      { text: 'native' + pageStem, roles: [] },
      { text: 'Native' + pageStem, roles: [] },
    ],
  }

  it('keeps the committed list on the paper and routine renames', () => {
    const block = concernAllowlist.checks['retired-names']
    expect(block.path).toEqual(retiredNames.path)
    expect(block.prefix).toEqual(retiredNames.prefix)
    expect(block.ordinary).toEqual(retiredNames.ordinary)
    expect(block.stem).toEqual(retiredNames.stem)
    expect(block.retained).toEqual([
      { file: 'docs/debugging-playbook.md', form: 'stem', token: `${pageStem}EditorViaWebKit`, count: 1 },
      { file: 'electron/gitRepoBackupStore.test.ts', form: 'folder', token: `${pages}/`, count: 1 },
      { file: 'electron/gitRepoBackupStore.test.ts', form: 'id prefix', token: `${pagePrefix}alpha`, count: 2 },
      { file: 'electron/gitRepoBackupStore.test.ts', form: 'prefix', token: `poutine.${page}`, count: 1 },
      { file: 'electron/gitRepoBackupStore.test.ts', form: 'stem', token: `${pageStem}RowId`, count: 1 },
      { file: 'src/domain/objectStorage.test.ts', form: 'id prefix', token: `${pagePrefix}abc123`, count: 2 },
      { file: 'src/tests/object-id-canonicalization-guards.test.ts', form: 'id prefix', token: pagePrefix, count: 2 },
      { file: 'swift/PoutineGitCore/Tests/PoutineGitCoreTests/SyncMergeSafetyTests.swift', form: 'folder', token: `${schedule}/`, count: 3 },
      { file: 'swift/PoutineGitCore/Tests/PoutineGitCoreTests/SyncMergeSafetyTests.swift', form: 'id prefix', token: schedulePrefix, count: 2 },
    ])
  })

  function tree(files: Record<string, string>) {
    return scanTree(files, { 'retired-names': retiredNames })
  }

  it('fails on a retired folder, id prefix and kind stem, and ignores the list file', () => {
    const result = tree({
      'notes/old.md': [
        `${pages}/${pagePrefix}alpha.toml`,
        `${schedule}/${schedulePrefix}demo.toml`,
        'path: `' + `${schedule}/` + '${id}.toml`,',
        `const ${page}EditorState = 1`,
        `const ${pageStem}ListFilters = 1`,
        `type ${digital}Ink = 1`,
        `format = "poutine.${page}.v1"`,
      ].join('\n'),
    })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain(`retired folder ${pages}/`)
    expect(result.output).toContain(`retired id prefix ${pagePrefix}alpha`)
    expect(result.output).toContain(`retired folder ${schedule}/`)
    expect(result.output).toContain(`retired id prefix ${schedulePrefix}demo`)
    expect(result.output).toContain(`retired stem ${page}EditorState`)
    expect(result.output).toContain(`retired stem ${pageStem}ListFilters`)
    expect(result.output).toContain(`retired stem ${digital}Ink`)
    expect(result.output).toContain(`retired prefix poutine.${page}`)
    expect(result.output).not.toContain('allowlist.json')
  })

  it('allows a Learn page, FSRS scheduling, the run trigger, the sidecar key and a prose slash', () => {
    const result = tree({
      'notes/ordinary.md': [
        'A Learn page and the web pages of a PDF.',
        'FSRS card scheduling calls scheduleCardReview.',
        "trigger: 'schedule'",
        'later schedule/run calls still work.',
        'The sidecar key pageId stays.',
        'background.schedule_failed is a log name.',
        'Document.page_content is a library field.',
        '/Only web pages/u',
        'const pageSize = 1',
        'const pageX = 0',
        'func scheduleIdle() {}',
        'ScheduleRequest stays on the notify method.',
        'type ListPageRow = { id: string }',
        'const listPageRows = 50',
        'type PageEnvelope<T> = { data: T[] }',
      ].join('\n'),
    })
    expect(result.status).toBe(0)
    expect(result.output).not.toContain('retired-names:')
  })

  it('keeps a retained proof and fails when that proof is missing or a new hit appears', () => {
    const proof = `${pages}/${pagePrefix}alpha.toml`
    const retained = [{ file: 'notes/old.md', form: 'folder', token: `${pages}/`, count: 1 }, { file: 'notes/old.md', form: 'id prefix', token: `${pagePrefix}alpha`, count: 1 }]
    const kept = scanTree({ 'notes/old.md': proof }, { 'retired-names': { ...retiredNames, retained } })
    expect(kept.status).toBe(0)
    const extra = scanTree({ 'notes/old.md': `${proof}\nconst ${page}EditorState = 1` }, { 'retired-names': { ...retiredNames, retained } })
    expect(extra.status).not.toBe(0)
    expect(extra.output).toContain(`retired stem ${page}EditorState`)
    const missing = scanTree({ 'notes/old.md': 'A Learn page.\n' }, { 'retired-names': { ...retiredNames, retained } })
    expect(missing.status).not.toBe(0)
    expect(missing.output).toContain(`retained folder ${pages}/ is 0 (required 1)`)
    expect(missing.output).toContain(`retained id prefix ${pagePrefix}alpha is 0 (required 1)`)
  })

  it('rejects a malformed token list', () => {
    const result = scanTree({ 'notes/old.md': 'ok\n' }, { 'retired-names': { path: 'nope' } })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('retired-names: path, prefix and ordinary must be lists')
  })

  it('rejects a malformed retained proof', () => {
    const result = scanTree({ 'notes/old.md': 'ok\n' }, { 'retired-names': { ...retiredNames, retained: [{ file: 'notes/old.md' }] } })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('retired-names: each retained proof needs a file, form, token and a count of at least 1.')
  })
})
