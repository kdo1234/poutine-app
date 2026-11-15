import { idStartsWithPrefix } from '../../domain/ids'
import { sqlIdentifier, type SqlConnection, type SqlRow } from './sqlConnection'
import { vaultScopeIds, type ReadModelDb } from './vaultScope'
import { placeholders } from './sqlInList'

/** One result set of the developer SQL console: column names and row values. */
export interface SqlConsoleResult {
  columns: string[]
  values: unknown[][]
  /** More rows matched than the console returns (`sqlConsoleRowCap`). */
  truncated?: boolean
}

/** The most rows one console statement returns (a read's answer is held in memory twice). */
const sqlConsoleRowCap = 1_000

/**
 * The PRAGMAs the console runs: each only reports (schema, indexes, build options), with no
 * argument that changes the connection. State-changing ones (`cache_size`, `busy_timeout`,
 * `reverse_unordered_selects`, `query_only`, `journal_mode`, …) are refused.
 */
const sqlConsoleReadOnlyPragmas: ReadonlySet<string> = new Set([
  'table_info', 'table_xinfo', 'table_list', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list',
  'collation_list', 'function_list', 'module_list', 'pragma_list', 'compile_options', 'encoding', 'integrity_check', 'quick_check',
])

/**
 * Tables the console reads unscoped: the device's own model-usage telemetry (`usage_logs`, the
 * owner's app-local store), which belongs to no vault (STORE-1 exemption).
 */
const deviceTables: ReadonlySet<string> = new Set(['usage_logs'])

/** Virtual tables that report on the whole file (page counts per table): never readable. */
const fileTables: ReadonlySet<string> = new Set(['dbstat', 'sqlite_dbpage'])

const statementKinds: ReadonlySet<string> = new Set(['select', 'with', 'pragma', 'explain'])

type Token = { kind: 'word' | 'quoted' | 'string' | 'number' | 'punct'; text: string; start: number }

function tokenize(sql: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  const closing = (open: string) => (open === '[' ? ']' : open)
  while (index < sql.length) {
    const char = sql[index] ?? ''
    if (/\s/u.test(char)) { index += 1; continue }
    if (char === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index)
      index = end < 0 ? sql.length : end + 1
      continue
    }
    if (char === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2)
      if (end < 0) throw new Error('The query has an unterminated comment.')
      index = end + 2
      continue
    }
    if (char === '\'' || char === '"' || char === '`' || char === '[') {
      const close = closing(char)
      let text = ''
      let cursor = index + 1
      for (;;) {
        if (cursor >= sql.length) throw new Error('The query has an unterminated string or quoted name.')
        if (sql[cursor] === close) {
          if (close !== ']' && sql[cursor + 1] === close) { text += close; cursor += 2; continue }
          break
        }
        text += sql[cursor]
        cursor += 1
      }
      tokens.push({ kind: char === '\'' ? 'string' : 'quoted', text, start: index })
      index = cursor + 1
      continue
    }
    const word = /^[\p{L}_][\p{L}\p{N}_$]*/u.exec(sql.slice(index))
    if (word) {
      tokens.push({ kind: 'word', text: word[0], start: index })
      index += word[0].length
      continue
    }
    const number = /^\d[\d.eE+-]*/u.exec(sql.slice(index))
    if (number) {
      tokens.push({ kind: 'number', text: number[0], start: index })
      index += number[0].length
      continue
    }
    tokens.push({ kind: 'punct', text: char, start: index })
    index += 1
  }
  return tokens
}

const isName = (token: Token | undefined) => token?.kind === 'word' || token?.kind === 'quoted'

type SqlConsoleStatement = {
  kind: 'select' | 'pragma' | 'explain'
  /** The statement without its trailing `;`. */
  sql: string
  /** Every name the statement mentions, lower-cased (the tables it may read are among them). */
  names: ReadonlySet<string>
}

/**
 * Checks the one statement the user typed: read-only (SELECT, WITH, EXPLAIN or a reporting
 * PRAGMA), a single statement, and naming no schema (`main.task`, `usage.usage_logs`): the
 * console reads the read's vaults through scoped copies that shadow the tables by name, so a
 * schema-qualified name is the one way around them.
 */
function parseSqlConsoleStatement(query: string, schemas: ReadonlySet<string> = new Set(['main', 'temp', 'usage', 'embeddings'])): SqlConsoleStatement {
  const trimmed = query.trim()
  if (!trimmed) throw new Error('Enter a SQL query.')
  const tokens = tokenize(trimmed)
  const first = tokens[0]?.kind === 'word' ? tokens[0].text.toLowerCase() : ''
  if (!statementKinds.has(first)) throw new Error('Only read-only SQL queries are allowed.')
  let end = tokens.length
  while (end > 0 && tokens[end - 1]?.kind === 'punct' && tokens[end - 1]?.text === ';') end -= 1
  const body = tokens.slice(0, end)
  if (body.some((token) => token.kind === 'punct' && token.text === ';')) throw new Error('Run one SQL statement at a time.')
  const names = new Set<string>()
  for (const [index, token] of body.entries()) {
    if (!isName(token)) continue
    const name = token.text.toLowerCase()
    names.add(name)
    if (schemas.has(name) && body[index + 1]?.kind === 'punct' && body[index + 1]?.text === '.') {
      throw new Error(`The SQL console reads only this window's vaults: drop the \`${token.text}.\` schema name.`)
    }
    if (fileTables.has(name)) throw new Error(`The SQL console can't read ${token.text}.`)
  }
  if (first === 'pragma') {
    const pragma = body[1]?.kind === 'word' ? body[1].text.toLowerCase() : ''
    if (!sqlConsoleReadOnlyPragmas.has(pragma) || body.some((token) => token.kind === 'punct' && token.text === '=')) {
      throw new Error(`The SQL console runs only reporting PRAGMAs (${[...sqlConsoleReadOnlyPragmas].join(', ')}).`)
    }
  }
  const sql = end === tokens.length ? trimmed : trimmed.slice(0, tokens[end]?.start).trimEnd()
  return { kind: first === 'pragma' ? 'pragma' : first === 'explain' ? 'explain' : 'select', sql, names }
}

type ConsoleTable = { schema: string; name: string; scoped: boolean }

/** The tables and views of every schema of `conn` the statement names. */
function namedTables(conn: SqlConnection, names: ReadonlySet<string>): ConsoleTable[] {
  const schemas = conn.all('PRAGMA database_list').map((row) => String(row.name)).filter((schema) => schema !== 'temp')
  const tables: ConsoleTable[] = []
  for (const schema of schemas) {
    for (const row of conn.all(`SELECT name FROM ${sqlIdentifier(schema)}.sqlite_master WHERE type IN ('table', 'view')`)) {
      const name = String(row.name)
      if (!names.has(name.toLowerCase()) || idStartsWithPrefix(name.toLowerCase(), 'sqlite')) continue
      const columns = conn.all('SELECT name FROM pragma_table_info(?, ?)', [name, schema]).map((column) => String(column.name))
      tables.push({ schema, name, scoped: columns.includes('vault_id') })
    }
  }
  return tables
}

/**
 * The developer SQL console's statement (the `sqlConsole` operation): the SQL the user typed,
 * read-only, over the read's vaults only (SEC-1). Every table or view it names is shadowed for
 * the statement by a TEMP copy holding just the scope's rows, and a statement naming a table with
 * no `vault_id` (an FTS index's internals, which hold every vault's text) is refused; the
 * device's usage telemetry stays readable. So another vault's rows, embeddings and index
 * internals are out of its reach; the copies are dropped after it. At most `sqlConsoleRowCap`
 * rows come back.
 */
export function readOnlySqlConsoleQuery({ conn, scope }: ReadModelDb, query: string): SqlConsoleResult[] {
  const vaults = vaultScopeIds(scope)
  if (vaults.length === 0) throw new Error('The SQL console reads a vault: open one first.')
  const schemas = new Set(['temp', ...conn.all('PRAGMA database_list').map((row) => String(row.name).toLowerCase())])
  const statement = parseSqlConsoleStatement(query, schemas)
  const shadows: string[] = []
  try {
    for (const table of namedTables(conn, statement.names)) {
      if (!table.scoped && deviceTables.has(table.name)) continue
      if (shadows.includes(table.name)) continue
      const source = `${sqlIdentifier(table.schema)}.${sqlIdentifier(table.name)}`
      conn.exec(`DROP TABLE IF EXISTS temp.${sqlIdentifier(table.name)}`)
      // A table with no vault column (an FTS index's internals) holds every vault's rows.
      if (!table.scoped) throw new Error(`The SQL console can't read ${table.name}: it is not kept per vault.`)
      conn.run(`CREATE TEMP TABLE ${sqlIdentifier(table.name)} AS SELECT * FROM ${source} WHERE "vault_id" IN (${placeholders(vaults)})`, vaults)
      shadows.push(table.name)
    }
    const sql = statement.kind === 'select' ? `SELECT * FROM (${statement.sql}) LIMIT ${sqlConsoleRowCap + 1}` : statement.sql
    const rows: SqlRow[] = conn.all(sql)
    if (rows.length === 0) return []
    const kept = rows.slice(0, sqlConsoleRowCap)
    const columns = Object.keys(kept[0] ?? {})
    return [{ columns, values: kept.map((row) => columns.map((column) => row[column])), ...(rows.length > sqlConsoleRowCap ? { truncated: true } : {}) }]
  } finally {
    for (const name of shadows) conn.exec(`DROP TABLE IF EXISTS temp.${sqlIdentifier(name)}`)
  }
}
