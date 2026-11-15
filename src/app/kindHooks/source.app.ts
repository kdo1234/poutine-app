// Source's app-layer hooks. Names only source (KIND-2).
import type { LayerHooks } from './kindHooks'
import { sourceSaveHooks, type SourceSaveHookContext } from './source.save'
import { makeSourceOrchestrators, type SourceOrchestratorContext } from '../orchestrators/sourceOrchestrators'

export type SourceHookContext = SourceOrchestratorContext & SourceSaveHookContext

type SourceFactory = ReturnType<typeof makeSourceOrchestrators>
/** The source functions beyond the hooks, spread onto `kindActions.source`. */
export type SourceExtras = Pick<SourceFactory, 'sourceCaptureFromFiles' | 'sourceImportFile' | 'sourceCreateFromFile'>

/** A file or link dropped on Sources. The shared shell calls this so it does not name the kind action. */
export function captureDroppedFiles(source: Pick<SourceExtras, 'sourceCaptureFromFiles'>, files: readonly File[], url: string): Promise<void> {
  return source.sourceCaptureFromFiles(files, url ? { url } : {})
}

export const sourceAppHooks = {
  ...sourceSaveHooks,
  createObject: (options, ctx) => makeSourceOrchestrators(ctx).sourceCreateFromButton(options),
  extras: (ctx): SourceExtras => {
    const factory = makeSourceOrchestrators(ctx)
    return {
      sourceCaptureFromFiles: factory.sourceCaptureFromFiles,
      sourceImportFile: factory.sourceImportFile,
      sourceCreateFromFile: factory.sourceCreateFromFile,
    }
  },
} satisfies LayerHooks<'app', 'source'>
