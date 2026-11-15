/**
 * Renderer for poutine-view blocks: live read-model table/chart views saved
 * as fenced YAML queries in markdown bodies, plus the MDXEditor code-block
 * descriptor that mounts them inside MarkdownBodyEditor. Read-only v1 —
 * "Edit query" edits the YAML text, never result rows. Invalid blocks render
 * an inline error card and never crash the editor.
 * See docs/object-table-block-design.md.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import { useCodeBlockEditorContext } from '@mdxeditor/editor'
import {
  POUTINE_VIEW_PAGE_STEP,
  parsePoutineViewBlock,
  patchPoutineViewSortSpan,
  poutineViewSpecWithExtraRows,
  type PoutineViewSpec,
} from '../domain/poutineViewBlock'
import { isCommitKey } from '../app/keyboardMatch'
import { useOverlayLayer } from './modalLayer'
import {
  poutineViewNumberText,
  type PoutineViewRollupResult,
} from '../domain/poutineViewRollups'
import { viewCellLinks, viewColumnLabel, viewCountText, viewEmptyText, viewGroupHeaders, viewKindTitle, viewSumText, type ViewCellTarget } from '../domain/viewCellLink'
import { queryPoutineViewResult, type PoutineViewQueryResult } from '../app/poutineViewQuery'
import { viewCellOpener } from '../app/viewCellOpen'
import { useOptionalNavigation } from '../app/contexts/NavigationContextHooks'
import type { WorkspaceOpenMode } from '../app/types'
import { useObjectLink } from './useObjectLink'
import { readModelListAvailabilityLabel, readModelListLoadingLabel } from '../app/readModelListRows'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { localDateKey } from '../app/uiText'
import { PoutineViewBarChart, PoutineViewLineChart, PoutineViewPieChart } from './PoutineViewCharts'
import { EmptyState, ProgressIndicator } from './FormAtoms'
import { TextButton } from './TextButton'
import { TextareaInput } from './TextareaInput'
import { useReadModelView } from '../app/readModel/hooks'
import { EditActionIcon, RefreshActionIcon } from './ActionIcons'
import { markdownTextLines } from '../domain/markdownLineEndings'
import { clamp } from '../domain/clamp'

type PoutineViewRunQuery = (spec: PoutineViewSpec) => PoutineViewQueryResult

export type PoutineViewBlockProps = {
  code: string
  editable: boolean
  runQuery: PoutineViewRunQuery
  onCodeChange?: (code: string) => void
  onOpenViewCell?: (target: ViewCellTarget, mode: WorkspaceOpenMode) => void
}

function PoutineViewQueryEditor({ code, onDone, onCancel }: {
  code: string
  onDone: (code: string) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(code)
  const rootRef = useRef<HTMLDivElement>(null)
  const invalid = !parsePoutineViewBlock(draft).ok
  // Escape cancels through the overlay owner (modal false: the editor stays usable). A local
  // keydown listener for Escape is the thing the R7 ban exists to stop.
  useOverlayLayer(rootRef, true, { modal: false, onEscape: onCancel })
  function commit() {
    if (!parsePoutineViewBlock(draft).ok) return
    onDone(draft)
  }
  return (
    <div className="poutine-view-query-editor" ref={rootRef}>
      <TextareaInput
        label="View query YAML"
        className="poutine-view-query-textarea"
        textareaClassName="textarea-control-input poutine-view-query-input"
        rows={clamp(markdownTextLines(draft).length + 1, 4, 16)}
        value={draft}
        onChange={setDraft}
        onKeyDown={(event) => {
          if (!isCommitKey(event)) return
          event.preventDefault()
          commit()
        }}
      />
      <div className="poutine-view-query-actions">
        <TextButton className="button-subtle" onClick={onCancel}>Cancel</TextButton>
        <TextButton className="button-subtle" disabled={invalid} onClick={commit}>Done</TextButton>
      </div>
    </div>
  )
}

function PoutineViewHeader({ title, editable, onRefresh, onEdit }: {
  title: string
  editable: boolean
  onRefresh?: () => void
  onEdit: () => void
}) {
  return (
    <div className="poutine-view-header">
      <span className="poutine-view-title">{title}</span>
      <span className="poutine-view-header-actions">
        {onRefresh ? (
          <button type="button" className="button-base button-icon-inline" aria-label="Refresh view" title="Refresh view" onClick={onRefresh}>
            <RefreshActionIcon size={14} aria-hidden="true" />
          </button>
        ) : null}
        {editable ? (
          <button type="button" className="button-base button-icon-inline" aria-label="Edit query" title="Edit query" onClick={onEdit}>
            <EditActionIcon size={14} aria-hidden="true" />
          </button>
        ) : null}
      </span>
    </div>
  )
}

function PoutineViewRollupSummary({ kind, rollups }: { kind: string; rollups: PoutineViewRollupResult[] }) {
  if (rollups.length === 0) return null
  return (
    <div className="poutine-view-rollups">
      {rollups.map((rollup, index) => {
        if (rollup.op === 'count') {
          return <p key={index} className="poutine-view-rollup-line">Count: {poutineViewNumberText(rollup.value)}</p>
        }
        if (rollup.op === 'sum') {
          return (
            <p key={index} className="poutine-view-rollup-line">{viewSumText(kind, rollup.field, rollup.value, rollup.skipped)}</p>
          )
        }
        return (
          <div key={index} className="poutine-view-table-wrap">
            <table className="poutine-view-table poutine-view-group-table">
              <thead>
                <tr>
                  {viewGroupHeaders(kind, rollup.field, rollup.sum).map((header) => <th key={header} scope="col">{header}</th>)}
                </tr>
              </thead>
              <tbody>
                {rollup.groups.map((group) => (
                  <tr key={group.key}>
                    <td>{group.label}</td>
                    <td>{poutineViewNumberText(group.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}

function PoutineViewCellLinks({ kind, column, row, onOpenViewCell }: {
  kind: string
  column: string
  row: PoutineViewQueryResult['rows'][number]
  onOpenViewCell?: (target: ViewCellTarget, mode: WorkspaceOpenMode) => void
}) {
  const links = viewCellLinks(kind, column, row)
  return (
    <>
      {links.map((link, index) => {
        const target = link.target
        const key = `${column}:${target?.id ?? index}`
        if (!target) return <span key={key}>{link.text}</span>
        return <PoutineViewCellLink key={key} target={target} text={link.text} missing={link.missing} onOpenViewCell={onOpenViewCell} />
      })}
    </>
  )
}

/** A view cell's object link: it opens through the one open click mapping and shows the object's menu (useObjectLink). */
function PoutineViewCellLink({ target, text, missing, onOpenViewCell }: {
  target: ViewCellTarget
  text: string
  missing: boolean
  onOpenViewCell?: (target: ViewCellTarget, mode: WorkspaceOpenMode) => void
}) {
  const link = useObjectLink({ kind: target.kind, id: target.id, title: text }, onOpenViewCell ? (mode) => onOpenViewCell(target, mode) : undefined)
  return (
    <button type="button" className={missing ? 'poutine-view-cell-link poutine-view-missing' : 'poutine-view-cell-link'} {...link}>
      {text}
    </button>
  )
}

function PoutineViewResult({ spec, result, onSort, onOpenViewCell, onShowMore }: {
  spec: PoutineViewSpec
  result: PoutineViewQueryResult
  onSort?: (field: string) => void
  onOpenViewCell?: (target: ViewCellTarget, mode: WorkspaceOpenMode) => void
  onShowMore?: () => void
}) {
  if (result.error) {
    return <p className="poutine-view-query-error" role="alert">{result.error}</p>
  }
  const chartLabel = spec.title ?? `${viewKindTitle(spec.kind)} ${spec.view} chart`
  if (spec.view !== 'table') {
    const series = result.chartSeries ?? []
    return (
      <>
        {spec.view === 'bar' ? <PoutineViewBarChart series={series} ariaLabel={chartLabel} /> : null}
        {spec.view === 'line' ? <PoutineViewLineChart series={series} ariaLabel={chartLabel} /> : null}
        {spec.view === 'pie' ? <PoutineViewPieChart series={series} ariaLabel={chartLabel} /> : null}
        <p className="poutine-view-footer">{result.loading ? readModelListAvailabilityLabel({ loading: true }) : viewCountText(spec.kind, result.rows.length, result.totalCount)}</p>
      </>
    )
  }
  return (
    <>
      <div className="poutine-view-table-wrap">
        <table className="poutine-view-table">
          <thead>
            <tr>
              {spec.columns.map((column) => (
                <th key={column} scope="col">
                  {onSort ? (
                    <TextButton className="button-subtle" onClick={() => onSort(column)}>{viewColumnLabel(spec.kind, column)}</TextButton>
                  ) : viewColumnLabel(spec.kind, column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.loading ? (
              <tr>
                <td colSpan={spec.columns.length}><ProgressIndicator label={readModelListLoadingLabel} /></td>
              </tr>
            ) : result.rows.length === 0 ? (
              <tr>
                <td colSpan={spec.columns.length}><EmptyState className="poutine-view-empty">{viewEmptyText(spec.kind)}</EmptyState></td>
              </tr>
            ) : result.rows.map((row, rowIndex) => (
              <tr key={typeof row.id === 'string' ? row.id : rowIndex}>
                {spec.columns.map((column) => (
                  <td key={column}>
                    <PoutineViewCellLinks kind={spec.kind} column={column} row={row} onOpenViewCell={onOpenViewCell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PoutineViewRollupSummary kind={spec.kind} rollups={result.rollups} />
      <p className="poutine-view-footer">{result.loading ? readModelListAvailabilityLabel({ loading: true }) : viewCountText(spec.kind, result.rows.length, result.totalCount)}</p>
      {!result.loading && onShowMore && result.rows.length < result.totalCount ? (
        <TextButton variant="subtle" onClick={onShowMore}>
          {`Show ${poutineViewNumberText(Math.min(POUTINE_VIEW_PAGE_STEP, result.totalCount - result.rows.length))} more`}
        </TextButton>
      ) : null}
    </>
  )
}

export function PoutineViewBlock({ code, editable, runQuery, onCodeChange, onOpenViewCell }: PoutineViewBlockProps) {
  const [editing, setEditing] = useState(false)
  const [refreshToken, setRefreshToken] = useState(0)
  const parsed = useMemo(() => parsePoutineViewBlock(code), [code])
  // N18: rows shown past the block's `limit`, a page at a time; a changed query starts over.
  const [paging, setPaging] = useState({ code, extraRows: 0 })
  const extraRows = paging.code === code ? paging.extraRows : 0
  const result = useMemo(
    () => (parsed.ok ? runQuery(poutineViewSpecWithExtraRows(parsed.spec, extraRows)) : null),
    // refreshToken deliberately re-runs the same query on manual refresh.
    [parsed, runQuery, refreshToken, extraRows], // eslint-disable-line react-hooks/exhaustive-deps
  )

  const commitDraft = useCallback((draft: string) => {
    setEditing(false)
    if (draft !== code) onCodeChange?.(draft)
  }, [code, onCodeChange])

  if (editing && editable) {
    return (
      <div className="poutine-view-block" data-testid="poutine-view-block">
        <PoutineViewQueryEditor code={code} onDone={commitDraft} onCancel={() => setEditing(false)} />
      </div>
    )
  }

  if (!parsed.ok) {
    return (
      <div className="poutine-view-block poutine-view-block-invalid" data-testid="poutine-view-block">
        <div className="poutine-view-error" role="alert">
          <PoutineViewHeader title="Invalid view block" editable={editable} onEdit={() => setEditing(true)} />
          <ul className="poutine-view-error-list">
            {parsed.errors.map((error, index) => <li key={index}>{error}</li>)}
          </ul>
          <pre className="poutine-view-error-source">{code}</pre>
        </div>
      </div>
    )
  }

  return (
    <div className="poutine-view-block" data-testid="poutine-view-block">
      <PoutineViewHeader
        title={parsed.spec.title ?? `${viewKindTitle(parsed.spec.kind)} view`}
        editable={editable}
        onRefresh={() => setRefreshToken((token) => token + 1)}
        onEdit={() => setEditing(true)}
      />
      {result ? (
        <PoutineViewResult
          spec={parsed.spec}
          result={result}
          onOpenViewCell={onOpenViewCell}
          onShowMore={() => setPaging({ code, extraRows: extraRows + POUTINE_VIEW_PAGE_STEP })}
          onSort={editable && onCodeChange ? (field) => {
            const next = patchPoutineViewSortSpan(code, field)
            if (next !== code) onCodeChange(next)
          } : undefined}
        />
      ) : null}
    </div>
  )
}

export function PoutineViewCodeBlockEditor({ code }: { code: string }) {
  const navigation = useOptionalNavigation()
  const { setCode, parentEditor } = useCodeBlockEditorContext()
  const readModel = useReadModelView()
  const { vaultSettings } = useVaultSettings()
  const currentUserId = vaultSettings.currentUserId
  const runQuery = useCallback<PoutineViewRunQuery>((spec) => queryPoutineViewResult(readModel, spec, {
    today: localDateKey(),
    ...(currentUserId ? { currentUserId } : {}),
  }), [readModel, currentUserId])
  const onOpenViewCell = useCallback((target: ViewCellTarget, mode: WorkspaceOpenMode) => {
    if (navigation) viewCellOpener(navigation)(target, mode)
  }, [navigation])
  return (
    <PoutineViewBlock
      code={code}
      editable={parentEditor.isEditable()}
      runQuery={runQuery}
      onCodeChange={setCode}
      onOpenViewCell={onOpenViewCell}
    />
  )
}
