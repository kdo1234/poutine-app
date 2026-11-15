import { taskEvalRunActive } from '../../eval/taskEvalRunStatus'
import { type ReactNode } from 'react'
import { FlaskConical } from 'lucide-react'
import type { WorkspacePanel } from '../../app/types'
import type { RenderPanelShell } from '../../app/renderPanelShell'
import { evalFileName, evalPanelKindLabel } from '../../eval/taskEvalFiles'
import type { useTaskEval } from '../../eval/useTaskEval'
import { useTaskEvalReady } from '../../app/lazyTaskEval'

export type TaskEvalApi = ReturnType<typeof useTaskEval>

export interface EvalPanelDeps {
  taskEval: TaskEvalApi
  rawButton: (onClick: () => void) => ReactNode
  renderPanelSaveAction: (label: string, disabled: boolean, onClick: () => void) => ReactNode
  openRawJsonPanel: (title: string, path: string, value: unknown) => void | Promise<void>
  renderPanelShell: RenderPanelShell
}

export function EvalPanel({ panel, deps }: { panel: Extract<WorkspacePanel, { type: 'eval' }>; deps: EvalPanelDeps }): ReactNode {
  const { taskEval } = deps
  // The eval runtime lives in a lazy host (app/lazyTaskEval.tsx); re-render on its state changes.
  useTaskEvalReady(taskEval)
  const title = panel.filePath ? `${evalPanelKindLabel(panel.evalTab)} · ${evalFileName(panel.filePath)}` : evalPanelKindLabel(panel.evalTab)
  const status = panel.evalTab === 'test-gen'
    ? taskEval.taskEvalStatusFor('test-gen').message
    : panel.evalTab === 'pairs'
      ? taskEval.taskEvalStatusForPanel('pairs', panel.filePath, panel.id).message
      : panel.evalTab === 'model-comparison'
        ? taskEval.taskEvalStatusForPanel('model-comparison', panel.filePath, panel.id).message
        : taskEval.taskEvalStatusForPanel('eval', panel.filePath, panel.id).message
  const kindLabel = status
    ? <>{evalPanelKindLabel(panel.evalTab)} <span className="panel-kind-status" aria-live="polite">{status}</span></>
    : evalPanelKindLabel(panel.evalTab)
  const { rawPath, rawValue } = taskEval.evalPanelRawTarget(panel)
  const evalHeaderActions = panel.evalTab === 'eval'
    ? deps.renderPanelSaveAction('Save Eval config', taskEvalRunActive(taskEval.taskEvalStatusFor('eval')), () => void taskEval.saveTaskEvalConfig())
    : null
  return deps.renderPanelShell(
    panel,
    title,
    <FlaskConical size={16} />,
    taskEval.renderPanel(panel.evalTab, panel.filePath, panel.id),
    kindLabel,
    deps.rawButton(() => void deps.openRawJsonPanel(`Raw ${evalFileName(rawPath || `${evalPanelKindLabel(panel.evalTab)}.${panel.evalTab === 'test-gen' ? 'toml' : 'json'}`)}`, rawPath || '', rawValue)),
    evalHeaderActions,
    undefined,
    true,
    { bodyRole: 'tool' },
  )
}
