import { resolve } from 'node:path'
import { build, type InlineConfig, type Rollup } from 'vite'
import { describe, expect, it } from 'vitest'

// Startup bundle budget (U5): the entry chunk the WebView/renderer must parse before first
// paint, and the heavy surfaces that must load on demand.
//
// The budget: the entry chunk stays under 2.4 MB, today's size (2.27 MB mobile, 2.28 MB desktop on
// 2026-11-14) plus headroom, so the test catches growth. The original plan's 1.5 MB is out of reach:
// react-dom alone is 553 KB. The eval hook and the assistant-ui chat runtime load as their own chunks
// (see src/app/lazyTaskEval.tsx, AssistantRuntimeBoundary).
const repoRoot = resolve(__dirname, '../..')
const mainChunkBudgetBytes = 2_400_000
/** Modules that must not be in the entry chunk: each is behind a lazy boundary. */
const lazyOnlyModules = [
  /node_modules\/katex\//u, // Learn math
  /src\/learn\/components\/LearnPanel\.tsx$/u,
  // Learn listening mode: its own chunk inside Learn (walk builder, players, screen).
  /src\/learn\/components\/ListeningScreen\.tsx$/u,
  /src\/learn\/listening\/(buildWalk|macListeningPlayer|listeningPlayerCore|applyListeningEvents)\.ts$/u,
  /src\/components\/SettingsPanel\.tsx$/u,
  /src\/components\/widgets\//u,
  /src\/components\/panels\/BrowserPanel\.tsx$/u,
  /src\/components\/AssistantChat\.tsx$/u,
  /src\/components\/MarkdownBodyEditor\.tsx$/u,
  /src\/components\/SyncPanel\.tsx$/u,
  /src\/components\/(Note|Task|Page|Transcript)ObjectPanel\.tsx$/u,
  /docs\/(user|technical)-guide\.md\?raw$/u,
  /src\/eval\/useTaskEval\.tsx$/u,
  /node_modules\/@assistant-ui\/core\//u,
  /node_modules\/assistant-stream\//u,
  // Loaded on first use (phases 1-9 wave 2 gate): markdown checklist parser, AI task
  // requests, scheduler runtime, overlay menus, sync panel models, sandbox bridge, and the
  // one-time membership migration.
  /node_modules\/(mdast-util-from-markdown|micromark)\//u,
  /src\/domain\/markdownStructure\.ts$/u,
  /src\/app\/aiTaskRequests\.ts$/u,
  /src\/services\/routineService\.ts$/u,
  /src\/components\/WorkspaceOverlayMenus\.tsx$/u,
  /src\/app\/syncPanelModels\.ts$/u,
  /src\/services\/sandboxBridge\.ts$/u,
  // Loaded on first use (phases 1-9 wave 4 gate: the merged waves had grown the entry
  // chunk to 1.51 MB): model provider implementations, the day panel and non-default
  // list views, editor field inputs, the iPhone menu drawer, Capacitor on non-native
  // shells, the three-way save merge, object merges, card review math, the scheduler
  // device directory and the eval file parsers.
  /src\/services\/(aiProviders|modelRequest|codingAgentClient|aiAgent|providerRelayClient)\.ts$/u,
  /src\/components\/panels\/DatePanel\.tsx$/u,
  /src\/components\/(CalendarPanel|TaskBoardView|TaskCalendarView)\.tsx$/u,
  /src\/components\/(SchemaFieldInput|ObjectReferenceControls|DynamicPickerInput)\.tsx$/u,
  /src\/components\/PhoneNavigationShell\.tsx$/u,
  /node_modules\/@capacitor\/core\//u,
  /src\/domain\/(objectThreeWayMerge|mergeTasks|mergeNotes|cardScheduling)\.ts$/u,
  /src\/app\/routineDevices\.ts$/u,
  /src\/eval\/taskEvalFiles\.ts$/u,
  // N1: iPhone/iPad note editor chrome (keyboard pill, bottom toolbar, details sheet,
  // section collapse, table and checklist rewrites) loads with the note editor.
  /src\/components\/(NoteEditorChrome|NoteDetailsSheet)\.tsx$/u,
  /src\/components\/(noteEditorChromeModel|noteEditorLayout|noteSectionCollapse)\.ts$/u,
  /src\/domain\/markdownTables\.ts$/u,
  // Debug-only invariant monitors: a lazy chunk main.tsx loads only in dev/test runs.
  /src\/app\/(devInvariants|devInvariantRules)\.ts$/u,
]

async function entryChunk(config: InlineConfig) {
  // Vitest sets NODE_ENV=test, which would make Vite bundle React's development build.
  const nodeEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  const result = await build({ ...config, mode: 'production', logLevel: 'silent', build: { ...config.build, write: false } })
    .finally(() => { process.env.NODE_ENV = nodeEnv })
  const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[]
  const chunks = outputs.flatMap((output) => output.output).filter((item): item is Rollup.OutputChunk => item.type === 'chunk')
  const entry = chunks.find((chunk) => chunk.isEntry && chunk.facadeModuleId?.endsWith('index.html'))
  if (!entry) throw new Error('entry chunk not found')
  return { bytes: Buffer.byteLength(entry.code), modules: Object.keys(entry.modules), chunkCount: chunks.length }
}

function eagerLazyModules(chunk: Awaited<ReturnType<typeof entryChunk>>) {
  return chunk.modules.filter((id) => lazyOnlyModules.some((pattern) => pattern.test(id)))
}

function budgetMessage(label: string, chunk: Awaited<ReturnType<typeof entryChunk>>) {
  return `${label}: entry chunk ${(chunk.bytes / 1e6).toFixed(2)} MB, budget ${mainChunkBudgetBytes / 1e6} MB`
}

async function mobileChunk() {
  return entryChunk({ configFile: resolve(repoRoot, 'vite.mobile.config.ts'), root: repoRoot })
}

async function desktopChunk() {
  const electronConfig = (await import('../../electron.vite.config')).default as { renderer: InlineConfig }
  const renderer = electronConfig.renderer
  return entryChunk({ ...renderer, configFile: false, root: repoRoot, build: { ...renderer.build, minify: renderer.build?.minify ?? false } })
}

// The tip gate runs the "lazy modules" tests (`-t "lazy modules"`); the byte budget tests run with the perf suite.
describe('startup bundle budget', { timeout: 180_000 }, () => {
  it('mobile (Capacitor WebView) keeps its lazy modules out of the entry chunk', async () => {
    expect(eagerLazyModules(await mobileChunk()), 'mobile: modules that should be lazy but are in the entry chunk').toEqual([])
  })

  it('desktop renderer keeps its lazy modules out of the entry chunk', async () => {
    expect(eagerLazyModules(await desktopChunk()), 'desktop: modules that should be lazy but are in the entry chunk').toEqual([])
  })

  it('mobile entry chunk stays within the byte budget', async () => {
    const chunk = await mobileChunk()
    expect(chunk.bytes, budgetMessage('mobile', chunk)).toBeLessThan(mainChunkBudgetBytes)
  })

  it('desktop entry chunk stays within the byte budget', async () => {
    const chunk = await desktopChunk()
    expect(chunk.bytes, budgetMessage('desktop', chunk)).toBeLessThan(mainChunkBudgetBytes)
  })
})
