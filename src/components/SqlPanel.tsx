import { Play } from 'lucide-react'
import { NoticeCard } from './NoticeCard'
import type { SqlConsoleResult as SqlQueryResult } from '../services/readModel/sqlConsole'
import { unknownScalarText } from '../domain/unknownText'
import { TextButton } from './TextButton'
import { EmptyState, SelectInput } from './FormAtoms'
import { TextareaInput } from './TextareaInput'

export type SqlPanelProps = {
  workspaceReady: boolean
  sqlQuery: string
  setSqlQuery: (value: string) => void
  sqlTableNames: string[]
  sqlError: string
  setSqlError: (value: string) => void
  sqlResults: SqlQueryResult[]
  runSqlQuery: (query?: string) => void
  selectSqlTable: (table: string) => void
}

export function SqlPanel({ workspaceReady, sqlQuery, setSqlQuery, sqlTableNames, sqlError, setSqlError, sqlResults, runSqlQuery, selectSqlTable }: SqlPanelProps) {
  return (
    <section className="sql-panel">
      <div className="screen-content sql-content">
        <form className="sql-query-form" onSubmit={(event) => { event.preventDefault(); runSqlQuery() }}>
          <div className="sql-query-field">Query
            <TextareaInput
              label="Query"
              className="sql-query-input"
              disabled={!workspaceReady}
              value={sqlQuery}
              rows={6}
              spellCheck={false}
              onChange={setSqlQuery}
              placeholder="Enter a read-only SQL query"
            />
          </div>
          <div className="dock-form-actions sql-actions">
            <div className="sql-table-picker">
              <span className="sr-only">Table</span>
              <SelectInput label="Table" controlClassName="field-control text-input-control" disabled={!workspaceReady || sqlTableNames.length === 0} value="" onChange={selectSqlTable}>
                <option value="">Choose table</option>
                {sqlTableNames.map((table) => <option value={table} key={table}>{table}</option>)}
              </SelectInput>
            </div>
            <TextButton type="submit" className="sql-run-query-button" icon={<Play />} disabled={!workspaceReady || !sqlQuery.trim()}>
              Run Query
            </TextButton>
            <small>Read-only SQL only</small>
          </div>
        </form>
        {sqlError ? <NoticeCard title="SQL query failed" message={sqlError} onDismiss={() => setSqlError('')} /> : null}
        <div className="sql-results">
          {sqlResults.length > 0 ? sqlResults.map((result, resultIndex) => (
            <section className="sql-result-set" key={`sql-result:${resultIndex}`}>
              {result.columns.length > 0 ? (
                <div className="screen-subscroll schema-table-wrap">
                  <table className="schema-table sql-table">
                    <thead>
                      <tr>
                        {result.columns.map((column) => <th key={column}>{column}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {result.values.length > 0 ? result.values.map((row, rowIndex) => (
                        <tr key={`sql-row:${resultIndex}:${rowIndex}`}>
                          {result.columns.map((column, columnIndex) => (
                            <td key={`${column}:${columnIndex}`}>{row[columnIndex] == null ? 'NULL' : unknownScalarText(row[columnIndex])}</td>
                          ))}
                        </tr>
                      )) : (
                        <tr>
                          <td colSpan={result.columns.length}>No rows</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              ) : <EmptyState>No columns</EmptyState>}
            </section>
          )) : <EmptyState>No query results</EmptyState>}
        </div>
      </div>
    </section>
  )
}
