import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ReadModelUnavailableError, type ReadModelReader } from '../services/readModel/client/types'
import type { SqlConsoleResult } from '../services/readModel/sqlConsole'
import { fakeReadModelReader } from '../test/readModelTestClient'

const readModel = vi.hoisted(() => ({ primary: null as ReadModelReader | null }))
vi.mock('../app/readModel/useReadModel', () => ({ useReadModel: () => ({ primary: readModel.primary }) }))

import { useSqlQuery } from './useSqlQuery'

function fakeConsole() {
  return fakeReadModelReader({
    sqlConsole: ({ sql }) => {
      if (sql.includes('broken')) throw new Error('bad sql')
      return [{ columns: ['query'], values: [[sql]] }]
    },
  })
}

describe('useSqlQuery', () => {
  it('scopes query results and errors by utility panel id', async () => {
    readModel.primary = fakeConsole()
    const { result } = renderHook(() => useSqlQuery())

    act(() => {
      const first = result.current.sqlPanelProps('utility:sql:a')
      first.setSqlQuery('select 1')
      first.runSqlQuery('select 1')
    })

    act(() => {
      const second = result.current.sqlPanelProps('utility:sql:b')
      second.setSqlQuery('select broken')
      second.runSqlQuery('select broken')
    })

    await waitFor(() => expect(result.current.sqlPanelProps('utility:sql:a')).toMatchObject({
      sqlQuery: 'select 1',
      sqlError: '',
      sqlResults: [{ columns: ['query'], values: [['select 1']] }],
    }))
    await waitFor(() => expect(result.current.sqlPanelProps('utility:sql:b')).toMatchObject({
      sqlQuery: 'select broken',
      sqlError: 'bad sql',
      sqlResults: [],
    }))
  })

  it('asks for a vault when the read model has no index', async () => {
    readModel.primary = { ...fakeConsole(), query: async () => { throw new ReadModelUnavailableError(['']) } }
    const { result } = renderHook(() => useSqlQuery())
    act(() => result.current.runSqlQuery('select 1'))
    await waitFor(() => expect(result.current.sqlError).toBe('Open a vault before querying the database.'))
  })

  it('shows only the latest run of a panel', async () => {
    let releaseFirst: (value: SqlConsoleResult[]) => void = () => {}
    const first = new Promise<SqlConsoleResult[]>((resolve) => { releaseFirst = resolve })
    const query = vi.fn()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(async () => [{ columns: ['n'], values: [[2]] }])
    readModel.primary = { ...fakeConsole(), query } as unknown as ReadModelReader
    const { result } = renderHook(() => useSqlQuery())
    act(() => result.current.runSqlQuery('select 1'))
    act(() => result.current.runSqlQuery('select 2'))
    await waitFor(() => expect(result.current.sqlResults).toEqual([{ columns: ['n'], values: [[2]] }]))
    await act(async () => { releaseFirst([{ columns: ['n'], values: [[1]] }]) })
    expect(result.current.sqlResults).toEqual([{ columns: ['n'], values: [[2]] }])
    expect(query).toHaveBeenCalledWith('sqlConsole', { sql: 'select 1' })
  })
})
