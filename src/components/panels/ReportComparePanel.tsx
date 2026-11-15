import type { ReactNode } from 'react'
import { buildSideBySideDiff } from '../../domain/textDiff'
import { useRoutineRunBodies } from '../../app/useRoutineRunBodies'
import { useWorkspace } from '../../app/contexts/WorkspaceContextHooks'
import { usePanelKit } from '../../app/contexts/PanelHelpersContextHooks'
import type { WorkspacePanel } from '../../app/types'
import { ProgressIndicator } from '../FormAtoms'

/**
 * Two runs of a routine side by side (B16 Compare): the older report on the left, the newer on the
 * right, a line diff between their bodies. Read-only; opened in a tab group of its own.
 */
export function ReportComparePanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'report-compare' }> }): ReactNode {
  const { objectRepository } = useWorkspace()
  const { objectReferenceLabel } = usePanelKit()
  const bodies = useRoutineRunBodies(objectRepository, [panel.leftReportId, panel.rightReportId])
  const left = bodies.get(panel.leftReportId)
  const right = bodies.get(panel.rightReportId)
  if (left === undefined || right === undefined) return <ProgressIndicator label="Loading runs…" className="report-compare-panel lazy-panel-placeholder" />
  const rows = buildSideBySideDiff(left, right)
  const changed = rows.filter((row) => row.kind === 'change').length
  return (
    <section className="report-compare-panel" aria-label="Compare runs">
      <header className="report-compare-header">
        <div className="report-compare-title">{objectReferenceLabel(panel.leftReportId)}</div>
        <div className="report-compare-title">{objectReferenceLabel(panel.rightReportId)}</div>
      </header>
      <div className="report-compare-summary" role="status">{changed === 0 ? 'No changes.' : `${changed} changed line${changed === 1 ? '' : 's'}`}</div>
      <div className="screen-subscroll report-compare-body" data-testid="report-compare-body">
        {rows.map((row, index) => (
          <div className={`report-compare-row is-${row.kind}`} key={index}>
            <pre className={`report-compare-cell is-left${row.kind === 'change' && row.left !== undefined ? ' is-removed' : ''}`}>{row.left ?? ''}</pre>
            <pre className={`report-compare-cell is-right${row.kind === 'change' && row.right !== undefined ? ' is-added' : ''}`}>{row.right ?? ''}</pre>
          </div>
        ))}
      </div>
    </section>
  )
}
