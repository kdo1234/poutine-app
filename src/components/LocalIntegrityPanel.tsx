import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { buildLocalIntegrityReport, runLocalIntegrityCheck, type IntegrityCategory, type IntegrityFinding, type LocalIntegrityReport } from '../app/localIntegrity'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import type { WorkspaceObject } from '../domain/types'
import { useReadModel } from '../app/readModel/useReadModel'
import { PanelIconButton } from './PanelIconButton'
import { ProgressIndicator } from './FormAtoms'
import { TextButton } from './TextButton'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { pushToMapList } from '../domain/mapList'
import { errorMessageOr } from '../domain/errors.ts'
import { nowDate } from '../domain/dateKeys'
import { openObjectAction } from '../app/actions/objectActions'

type IntegrityPanelState =
  | { status: 'idle'; report: LocalIntegrityReport | null; error: string }
  | { status: 'running'; report: LocalIntegrityReport | null; error: string }
  | { status: 'ready'; report: LocalIntegrityReport; error: string }
  | { status: 'error'; report: LocalIntegrityReport | null; error: string }

const categoryLabels: Record<IntegrityCategory, string> = {
  'missing-reference': 'Missing References',
  'orphaned-page-row': 'Orphaned Page Rows',
  'invalid-toml': 'Invalid TOML',
  'unindexed-file': 'Unindexed Files',
  'dirty-git': 'Dirty Git State',
  'duplicate-id': 'Duplicate IDs',
  'broken-asset': 'Broken Asset Links',
  'parent-cycle': 'Parent Cycles',
  'parent-depth': 'Parent Depth Over 10',
}

const categoryOrder = Object.keys(categoryLabels) as IntegrityCategory[]

export function LocalIntegrityPanel({
  vaultPath,
  workspaceObjects,
}: {
  vaultPath: string
  workspaceObjects: readonly WorkspaceObject[]
}): ReactNode {
  const [state, setState] = useState<IntegrityPanelState>({ status: 'idle', report: null, error: '' })
  const canRun = vaultPath.trim() !== '' && vaultPath !== noVaultSelectedLabel
  // The vault's read model: the fallback when the persisted index can't be read fresh.
  const { client, primary: readModel } = useReadModel()
  // Bumped by every change event for the vault: the check re-runs when the index changes.
  const [indexGeneration, setIndexGeneration] = useState(0)
  useEffect(() => client.subscribe((event) => {
    if (event.vaultId === readModel.scope) setIndexGeneration((generation) => generation + 1)
  }), [client, readModel])
  // Monotonic counter: only the most recently started run may commit its result.
  // Without this, a slow stale run (started before an index change) can
  // finish after a faster fresh run and overwrite the correct result.
  const runGenRef = useRef(0)
  // Keep workspaceObjects in a ref so it doesn't cause runCheck to be recreated
  // on every object edit. runCheck only needs to re-trigger automatically when
  // the index or vault path changes; workspaceObjects are read at call time.
  const workspaceObjectsRef = useRef(workspaceObjects)
  workspaceObjectsRef.current = workspaceObjects

  const runCheck = useCallback(async () => {
    const myGen = ++runGenRef.current
    const currentObjects = workspaceObjectsRef.current
    if (!canRun) {
      setState({
        status: 'ready',
        report: buildLocalIntegrityReport({ vaultPath, workspaceObjects: currentObjects, indexSnapshot: null, now: nowDate().toISOString() }),
        error: 'Choose a vault before running integrity checks.',
      })
      return
    }
    setState((current) => ({ ...current, status: 'running', error: '' }))
    try {
      const report = await runLocalIntegrityCheck({ vaultPath, workspaceObjects: currentObjects, readModel })
      if (myGen !== runGenRef.current) return  // superseded by a newer run
      setState({ status: 'ready', report, error: '' })
    } catch (error) {
      if (myGen !== runGenRef.current) return
      setState((current) => ({
        status: 'error',
        report: current.report,
        error: errorMessageOr(error, 'Unable to run integrity checks.'),
      }))
    }
  }, [canRun, vaultPath, readModel])  // workspaceObjects intentionally omitted — read from ref

  // Runs on open, on a vault change and on every index change of the vault.
  useEffect(() => {
    void runCheck()
  }, [runCheck, indexGeneration])

  const report = state.report
  const groupedFindings = useMemo(() => {
    const byCategory = new Map<IntegrityCategory, IntegrityFinding[]>()
    for (const category of categoryOrder) byCategory.set(category, [])
    for (const finding of report?.findings ?? []) {
      pushToMapList(byCategory, finding.category, finding)
    }
    return byCategory
  }, [report])

  return (
    <section className="local-integrity-panel" aria-label="Local-first integrity checker">
      <header className="local-integrity-toolbar">
        <div className="local-integrity-status">
          {report?.status === 'clean' ? <CheckCircle2 size={18} aria-hidden="true" /> : <AlertTriangle size={18} aria-hidden="true" />}
          <div>
            <strong>{report ? integrityStatusLabel(report) : 'Integrity not checked'}</strong>
            <small className="settings-muted">{report ? `${report.scannedFileCount} files scanned · ${report.indexedObjectCount} indexed objects` : 'Run checks against the current vault.'}</small>
          </div>
        </div>
        <PanelIconButton
          label="Run integrity checks"
          title="Run checks"
          disabled={!canRun || state.status === 'running'}
          onClick={() => void runCheck()}
        >
          <RefreshActionIcon size={14} />
        </PanelIconButton>
      </header>

      {state.status === 'running' ? <ProgressIndicator label="Checking vault integrity…" /> : null}
      {state.error ? <p className="local-integrity-error">{state.error}</p> : null}

      {report ? (
        <>
          <div className="local-integrity-summary" aria-label="Integrity check summary">
            {categoryOrder.map((category) => (
              <div className="local-integrity-summary-card" key={category}>
                <span>{categoryLabels[category]}</span>
                <strong>{report.summary[category]}</strong>
              </div>
            ))}
          </div>
          <div className="local-integrity-findings">
            {categoryOrder.map((category) => (
              <IntegrityFindingGroup
                key={category}
                category={category}
                findings={groupedFindings.get(category) ?? []}
              />
            ))}
          </div>
        </>
      ) : null}
    </section>
  )
}

function integrityStatusLabel(report: LocalIntegrityReport) {
  if (report.status === 'clean') return 'No integrity issues found'
  if (report.status === 'unavailable') return 'Integrity checks unavailable'
  return `${report.findings.length} integrity issue${report.findings.length === 1 ? '' : 's'} found`
}

/** A2: a parent cycle or a chain over the depth limit is fixed in the object's own panel (its parent picker). */
const fixParentCategories: ReadonlySet<IntegrityCategory> = new Set(['parent-cycle', 'parent-depth'])

function IntegrityFindingGroup({ category, findings }: { category: IntegrityCategory; findings: readonly IntegrityFinding[] }) {
  const { navActions } = useNavigation()
  return (
    <section className="local-integrity-group">
      <h2>{categoryLabels[category]}</h2>
      {findings.length > 0 ? (
        <ul>
          {findings.map((finding) => (
            <li className={`local-integrity-finding is-${finding.severity}`} key={finding.id}>
              <strong>{finding.title}</strong>
              <span>{finding.detail}</span>
              {finding.path ? <code>{finding.path}</code> : null}
              {fixParentCategories.has(category) && finding.objectId && finding.objectKind ? (
                <TextButton onClick={() => openObjectAction(navActions, { kind: finding.objectKind, id: finding.objectId ?? '' })}>Fix parent</TextButton>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <small className="settings-muted">No issues.</small>
      )}
    </section>
  )
}
