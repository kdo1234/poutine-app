/**
 * Copy Diagnostics content for Mac and iOS (OB4). Mac's save dialog writes this text
 * (electron/main.ts saveDiagnosticBundle). iOS shares the same text and writes no vault file.
 * Paths go through redactedPathToken, and each log is redacted again (PV1). The macOS crash
 * sentence stays; this module does not collect crash reports.
 */
import { componentStatuses, type ComponentStatusReport } from '../src/domain/componentStatus'
import { hostPlatform } from './platform/host'
import { redactJsonLines, redactLogDetails, redactString, redactedPathToken, redactedTextToken } from '../src/services/logRedaction'

/** Native JSONL files already written under `.poutine/diagnostics/` (not the renderer log). */
export const diagnosticNativeLogNames = ['conflict-resolutions.jsonl', 'native-mlx-debug.jsonl'] as const

export type DiagnosticComponentStatus = {
  id: string
  version: string
  status: string
}

export type DiagnosticComponentSource = {
  id: string
  kind: string
  platforms: readonly string[]
}

/** One component's state in the bundle; `unknown` when no owner reported it (never claimed Not set up). */
export type DiagnosticComponentState = { id: string; state: string; reason: string; checkedAt: string }

/** Every component of the status model: main's part merged with the window's, a part nobody reported is `unknown`. */
export function diagnosticComponentStates(report: ComponentStatusReport, checkedAt: string): DiagnosticComponentState[] {
  return componentStatuses(report, checkedAt).map(({ id }) => {
    const reported = report[id]
    return reported ? { id, state: reported.state, reason: reported.reason ?? '', checkedAt: reported.checkedAt } : { id, state: 'unknown', reason: '', checkedAt }
  })
}

const windowOwnedComponents = ['ollama', 'sync'] as const
const runningStates: ReadonlySet<unknown> = new Set(['not-set-up', 'starting', 'running', 'stopped', 'unreachable'])

/** The window's part of the status model (Ollama and sync) as it arrives over IPC: only well-formed entries of those two ids. */
export function windowComponentReport(raw: unknown): ComponentStatusReport {
  const report: ComponentStatusReport = {}
  if (typeof raw !== 'object' || raw === null) return report
  for (const id of windowOwnedComponents) {
    const entry = (raw as Record<string, unknown>)[id]
    if (typeof entry !== 'object' || entry === null) continue
    const { state, reason, checkedAt } = entry as Record<string, unknown>
    if (!runningStates.has(state) || typeof checkedAt !== 'string') continue
    report[id] = { state: state as 'running', ...(typeof reason === 'string' ? { reason } : {}), checkedAt }
  }
  return report
}

export type DiagnosticBundleInput = {
  exportedAt: string
  appVersion: string
  osVersion: string
  platform: string
  arch: string
  vaultRoot: string
  gitBranch: string
  watchedVaults: readonly string[]
  recentVaults: readonly string[]
  settings: Record<string, unknown>
  mainLog: string
  rendererTail: string
  nativeLogs: Readonly<Record<string, string>>
  lastAction: string
  components: readonly DiagnosticComponentStatus[]
  /** What each component is doing now (src/domain/componentStatus.ts): Ollama, MLX, LAN helper, sync. */
  componentStates: readonly DiagnosticComponentState[]
}

/** A JSON document (`last-action.json`) redacted, or only its length when it does not parse. */
function redactedJsonDocument(text: string): unknown {
  if (!text.trim()) return null
  try {
    return redactLogDetails(JSON.parse(text) as unknown)
  } catch {
    return redactedTextToken(text)
  }
}

/** Main-process log lines are prose, not JSONL: scrub each line, keep the event text. */
function redactProseLog(text: string): string {
  if (!text) return ''
  return text.split(/\r?\n/u).map((line) => redactString(line)).join('\n')
}

function redactedNativeLogs(logs: Readonly<Record<string, string>>): Record<string, string> {
  const redacted: Record<string, string> = {}
  for (const [name, text] of Object.entries(logs)) {
    if (!text.trim()) continue
    const key = name.includes('/') || name.includes('\\') ? redactedPathToken(name) : name
    redacted[key] = redactJsonLines(text)
  }
  return redacted
}

/**
 * The renderer tail: the vault runtime log when it has lines (mobile still appends it),
 * otherwise the 300-entry tail file desktop keeps after events go to main.log.
 */
export function rendererTailText(tailFile: string, runtimeLog: string): string {
  return runtimeLog.trim() ? runtimeLog : tailFile
}

/**
 * Installed versions from the components record, plus the registry kind when nothing
 * is installed. Not the item 92 running-state model.
 */
export function diagnosticComponentRows(
  entries: readonly DiagnosticComponentSource[],
  installed: Readonly<Record<string, { version?: string } | undefined>>,
  platform: string,
): DiagnosticComponentStatus[] {
  return entries.filter((entry) => entry.platforms.includes(platform)).map((entry) => {
    const version = installed[entry.id]?.version ?? ''
    const status = version
      ? 'installed'
      : entry.kind === 'system' ? 'system'
      : entry.kind === 'builtin' ? 'builtin'
      : entry.kind === 'external' ? 'external'
      : 'not-installed'
    return { id: entry.id, version, status }
  })
}

/** OB1: this app collects no crash reports. macOS keeps its own; other desktops do not cite ~/Library. */
export function nativeCrashReportNote(platform: NodeJS.Platform = hostPlatform()): string {
  if (platform === 'darwin') {
    return 'Native crashes are in ~/Library/Logs/DiagnosticReports as Poutine*.ips files (macOS keeps them; Poutine does not collect them).'
  }
  return 'This app does not collect crash reports.'
}

export function diagnosticBundleText(input: DiagnosticBundleInput): string {
  const bundle = {
    exportedAt: input.exportedAt,
    appVersion: redactString(input.appVersion),
    osVersion: redactString(input.osVersion),
    platform: redactString(input.platform),
    arch: redactString(input.arch),
    vault: redactedPathToken(input.vaultRoot),
    gitBranch: redactedTextToken(input.gitBranch),
    watchedVaults: input.watchedVaults.map(redactedPathToken),
    recentVaults: input.recentVaults.map(redactedPathToken),
    settings: redactLogDetails(input.settings),
    components: input.components.map((row) => ({
      id: redactString(row.id),
      version: redactString(row.version),
      status: redactString(row.status),
    })),
    componentStates: input.componentStates.map((row) => ({ ...row, reason: redactString(row.reason) })),
    mainLog: redactProseLog(input.mainLog),
    rendererTail: redactJsonLines(input.rendererTail),
    nativeLogs: redactedNativeLogs(input.nativeLogs),
    lastAction: redactedJsonDocument(input.lastAction),
    nativeCrashReports: nativeCrashReportNote(),
  }
  return `${JSON.stringify(bundle, null, 2)}\n`
}
