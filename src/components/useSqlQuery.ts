import { useRef, useState } from 'react'
import { quoteSqlIdentifier } from '../app/appHelpers'
import { useReadModel } from '../app/readModel/useReadModel'
import { isReadModelUnavailableError } from '../services/readModel/client/types'
import type { SqlConsoleResult as SqlQueryResult } from '../services/readModel/sqlConsole'
import { errorMessageOr } from '../domain/errors.ts'

type SqlPanelState = {
  sqlQuery: string
  sqlResults: SqlQueryResult[]
  sqlError: string
}

const defaultSqlPanelState: SqlPanelState = {
  sqlQuery: '',
  sqlResults: [],
  sqlError: '',
}

/**
 * The developer SQL console's state per utility panel. Queries run through the primary
 * vault's read model (the `sqlConsole` operation); a panel shows only its latest run.
 */
export function useSqlQuery() {
  const { primary: readModel } = useReadModel()
  const [sqlPanelStateById, setSqlPanelStateById] = useState<Record<string, SqlPanelState>>({})
  const runGenerationByPanel = useRef(new Map<string, number>())
  const defaultPanelId = 'utility:sql'

  function sqlStateForPanel(panelId = defaultPanelId) {
    return sqlPanelStateById[panelId] ?? defaultSqlPanelState
  }

  function patchSqlPanelState(panelId: string, patch: Partial<SqlPanelState>) {
    setSqlPanelStateById((current) => ({
      ...current,
      [panelId]: { ...(current[panelId] ?? defaultSqlPanelState), ...patch },
    }))
  }

  function setSqlQueryForPanel(panelId: string, sqlQuery: string) {
    patchSqlPanelState(panelId, { sqlQuery })
  }

  function setSqlErrorForPanel(panelId: string, sqlError: string) {
    patchSqlPanelState(panelId, { sqlError })
  }

  function runSqlQueryForPanel(panelId: string, query = sqlStateForPanel(panelId).sqlQuery) {
    const generation = (runGenerationByPanel.current.get(panelId) ?? 0) + 1
    runGenerationByPanel.current.set(panelId, generation)
    const latest = () => runGenerationByPanel.current.get(panelId) === generation
    const pending = readModel.query('sqlConsole', { sql: query })
    void (async () => {
      let results: Awaited<typeof pending>
      try {
        results = await pending
      } catch (error) {
        if (!latest()) return
        const sqlError = isReadModelUnavailableError(error)
          ? 'Open a vault before querying the database.'
          : errorMessageOr(error, 'Unable to run SQL query.')
        patchSqlPanelState(panelId, { sqlResults: [], sqlError })
        return
      }
      if (latest()) patchSqlPanelState(panelId, { sqlResults: results, sqlError: '' })
    })()
  }

  function selectSqlTableForPanel(panelId: string, table: string) {
    if (!table) return
    const query = `select * from ${quoteSqlIdentifier(table)}`
    patchSqlPanelState(panelId, { sqlQuery: query })
    runSqlQueryForPanel(panelId, query)
  }

  function sqlPanelProps(panelId: string) {
    const state = sqlStateForPanel(panelId)
    return {
      sqlQuery: state.sqlQuery,
      setSqlQuery: (value: string) => setSqlQueryForPanel(panelId, value),
      sqlResults: state.sqlResults,
      sqlError: state.sqlError,
      setSqlError: (value: string) => setSqlErrorForPanel(panelId, value),
      runSqlQuery: (query?: string) => runSqlQueryForPanel(panelId, query),
      selectSqlTable: (table: string) => selectSqlTableForPanel(panelId, table),
    }
  }

  const defaultState = sqlStateForPanel(defaultPanelId)
  return {
    sqlQuery: defaultState.sqlQuery,
    setSqlQuery: (value: string) => setSqlQueryForPanel(defaultPanelId, value),
    sqlResults: defaultState.sqlResults,
    sqlError: defaultState.sqlError,
    setSqlError: (value: string) => setSqlErrorForPanel(defaultPanelId, value),
    runSqlQuery: (query?: string) => runSqlQueryForPanel(defaultPanelId, query),
    selectSqlTable: (table: string) => selectSqlTableForPanel(defaultPanelId, table),
    sqlPanelProps,
  }
}
