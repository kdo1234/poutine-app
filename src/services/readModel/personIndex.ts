import { peopleMentionKeys, personNameWords } from '../../domain/peopleContext'
import { normalizeEmail } from '../../domain/personEmail'
import { personEmails } from '../../domain/personRecord'
import { candidateFullName, foldPersonText, personEditDistance, personFuzzyMaxDistance, personFuzzyTokens } from '../../domain/personResolver'
import type { PersonRecord } from '../../domain/types'
import type { IndexExtras } from './kindIndexExtras'
import { objectRefsToIdIndex } from './objectRefs'
import { sameVaultSql, vaultScopeSql, type ReadModelDb, type VaultWriteDb } from './vaultScope'
import { placeholders, sqlInList, sqlInListChunks } from './sqlInList'
import { compareCodePoints } from '../../domain/compareCodePoints'
import { scalarText } from '../../domain/scalarText'
import { clamp } from '../../domain/clamp'
import { uniqueSorted } from '../../domain/uniqueSorted'

// Email-keyed people read model (people-email-keyed.md §2.4):
//  - person_emails: every normalized address → the people holding it. Not
//    unique on purpose: two devices can each create a person for one address
//    before they sync, and the index must record that (the auto-merge pass
//    collapses the group) instead of failing the upsert.
//  - person_merged_ids: the survivor's synced `mergedIds` redirect map, so a
//    reference to a merged-away id created offline still resolves.
//  - "who references these people" is the generic object_refs index
//    (objectRefs.ts): every object → object reference, nested rows and
//    markdown links included. Merges rewrite the referrers found there
//    instead of scanning the vault.
//  - person_tracker_accounts: `[external] trackerAccounts` keys
//    (`<tracker connection>:<tracker user id>`, docs/tracker-mirror.md
//    "People") → the person, so the tracker mirror maps a tracker that hides
//    emails (Jira Cloud accountIds) onto email-keyed people.
//  - person_name_keys: the person resolver's folded name keys (`foldPersonText`, written
//    here at index time like `title_fold`, so SQL compares names the way the resolver
//    does): `full` (the full name, '' without one: exact-name matches, same-name people,
//    the everyone-by-name order), `first` and `last` (the first-name step; with `full`,
//    the prefix step's range lookups) and `word` (a name word that is not the whole first
//    or last name: with `first` and `last`, `query_people` mentions).
//  - person_fuzzy_tokens + person_fuzzy_fts: every token the fuzzy step measures (name
//    tokens, email local parts), padded with two sentinels on each side, in a contentless
//    trigram FTS5 table keyed by the token row: a token within the fuzzy distance shares
//    enough padded trigrams with the query (the q-gram lemma), so the trigram lookup finds
//    every fuzzy candidate; the token row keeps its person and length.
// Every row belongs to one vault (`vault_id`): people of two vaults never group.

const personIdPattern = /^person_[a-z0-9_]+$/

export function personIndexSchemaSql(): string[] {
  return [
    // WITHOUT ROWID: the primary key holds every column, so an address lookup is one covering seek.
    'CREATE TABLE IF NOT EXISTS "person_emails" ("vault_id" TEXT NOT NULL, "email" TEXT NOT NULL, "personId" TEXT NOT NULL, "isPrimary" INTEGER NOT NULL DEFAULT 0, PRIMARY KEY ("vault_id", "email", "personId")) WITHOUT ROWID;',
    // Covering: a person's addresses (primary first) without visiting the table.
    'CREATE INDEX IF NOT EXISTS "idx_person_emails_personId" ON "person_emails" ("vault_id", "personId", "isPrimary", "email");',
    'CREATE TABLE IF NOT EXISTS "person_merged_ids" ("vault_id" TEXT NOT NULL, "mergedId" TEXT NOT NULL, "personId" TEXT NOT NULL, PRIMARY KEY ("vault_id", "mergedId", "personId"));',
    'CREATE INDEX IF NOT EXISTS "idx_person_merged_ids_personId" ON "person_merged_ids" ("vault_id", "personId");',
    'CREATE TABLE IF NOT EXISTS "person_tracker_accounts" ("vault_id" TEXT NOT NULL, "account" TEXT NOT NULL, "personId" TEXT NOT NULL, PRIMARY KEY ("vault_id", "account", "personId"));',
    'CREATE INDEX IF NOT EXISTS "idx_person_tracker_accounts_personId" ON "person_tracker_accounts" ("vault_id", "personId");',
    'CREATE TABLE IF NOT EXISTS "person_name_keys" ("vault_id" TEXT NOT NULL, "kind" TEXT NOT NULL, "key" TEXT NOT NULL, "personId" TEXT NOT NULL, PRIMARY KEY ("vault_id", "kind", "key", "personId")) WITHOUT ROWID;',
    'CREATE INDEX IF NOT EXISTS "idx_person_name_keys_personId" ON "person_name_keys" ("vault_id", "personId", "kind");',
    'CREATE TABLE IF NOT EXISTS "person_fuzzy_tokens" ("token_rowid" INTEGER PRIMARY KEY, "vault_id" TEXT NOT NULL, "personId" TEXT NOT NULL, "length" INTEGER NOT NULL);',
    'CREATE INDEX IF NOT EXISTS "idx_person_fuzzy_tokens_personId" ON "person_fuzzy_tokens" ("vault_id", "personId");',
    // Contentless (the padded text is not stored; the fuzzy step re-reads the person's tokens
    // from its row), rowid = the token row's; deletable by rowid. No `vault_id`: the token row has it.
    `CREATE VIRTUAL TABLE IF NOT EXISTS "${personFuzzyFtsTable}" USING fts5("padded", content='', contentless_delete=1, tokenize='trigram case_sensitive 1');`,
  ]
}

/** The trigram FTS table of person fuzzy tokens (no `vault_id`: the vault re-key leaves it be). */
export const personFuzzyFtsTable = 'person_fuzzy_fts'

const fullNameKey = 'full'
const firstNameKey = 'first'
const lastNameKey = 'last'
const nameWordKey = 'word'
/** The keys the prefix step's tokens are (personNameTokens: first, last and full name). */
const nameTokenKeys = [firstNameKey, lastNameKey, fullNameKey]
/** The keys a mentioned name word can equal (personNameWords: words of the first and last name). */
const nameWordKeys = [firstNameKey, lastNameKey, nameWordKey]
/** Pads a fuzzy token on both sides (two sentinels: the q-gram lemma's padding for trigrams). */
// Built from its code point: a literal control character would end up in the iOS index bundle's Swift source.
const fuzzyPad = String.fromCharCode(1)

function paddedFuzzyCodePoints(token: string) {
  return [fuzzyPad, fuzzyPad, ...Array.from(token), fuzzyPad, fuzzyPad]
}

function personNameKeyRows(person: PersonRecord, emails: readonly string[]) {
  const candidate = { firstName: String(person.firstName ?? ''), lastName: String(person.lastName ?? ''), emails }
  const keys = new Map<string, Set<string>>()
  const add = (kind: string, key: string) => {
    if (key) keys.set(kind, (keys.get(kind) ?? new Set<string>()).add(key))
  }
  // Every person has a full-name key ('' without a name), so the full-name index orders everyone.
  keys.set(fullNameKey, new Set([foldPersonText(candidateFullName(candidate))]))
  const first = foldPersonText(candidate.firstName)
  const last = foldPersonText(candidate.lastName)
  add(firstNameKey, first)
  add(lastNameKey, last)
  // personNameTokens(candidate) are exactly these first, last and full keys (the prefix step reads them).
  // A name word that is the whole first or last name is found under that key.
  for (const word of personNameWords(candidate)) if (word !== first && word !== last) add(nameWordKey, word)
  return { keys, fuzzyTokens: [...new Set(personFuzzyTokens(candidate))] }
}

export function upsertPersonIndexRows(target: VaultWriteDb, record: Record<string, unknown>) {
  const id = typeof record.id === 'string' ? record.id : ''
  if (!id) return
  const { conn, vaultId } = target
  const person = record as unknown as PersonRecord
  deletePersonIndexRows(target, id)
  personEmails(person).forEach((email, index) => {
    conn.run('INSERT OR IGNORE INTO "person_emails" ("vault_id", "email", "personId", "isPrimary") VALUES (?, ?, ?, ?)', [vaultId, email, id, index === 0 ? 1 : 0])
  })
  const trackerAccounts = person.external?.trackerAccounts
  for (const account of Array.isArray(trackerAccounts) ? trackerAccounts : []) {
    if (typeof account === 'string' && account) conn.run('INSERT OR IGNORE INTO "person_tracker_accounts" ("vault_id", "account", "personId") VALUES (?, ?, ?)', [vaultId, account, id])
  }
  for (const mergedId of person.mergedIds ?? []) {
    if (mergedId !== id && personIdPattern.test(mergedId)) {
      conn.run('INSERT OR IGNORE INTO "person_merged_ids" ("vault_id", "mergedId", "personId") VALUES (?, ?, ?)', [vaultId, mergedId, id])
    }
  }
  const { keys, fuzzyTokens } = personNameKeyRows(person, personEmails(person))
  for (const [keyKind, values] of keys) {
    for (const key of values) conn.run('INSERT OR IGNORE INTO "person_name_keys" ("vault_id", "kind", "key", "personId") VALUES (?, ?, ?, ?)', [vaultId, keyKind, key, id])
  }
  for (const token of fuzzyTokens) {
    conn.run('INSERT INTO "person_fuzzy_tokens" ("vault_id", "personId", "length") VALUES (?, ?, ?)', [vaultId, id, Array.from(token).length])
    conn.run(`INSERT INTO "${personFuzzyFtsTable}" (rowid, "padded") VALUES (last_insert_rowid(), ?)`, [paddedFuzzyCodePoints(token).join('')])
  }
}

export function deletePersonIndexRows({ conn, vaultId }: VaultWriteDb, id: string) {
  if (!id) return
  // The fuzzy tokens' FTS entries first (by rowid: a point delete each), then their rows.
  const vault = vaultScopeSql(vaultId)
  for (const row of conn.all(`SELECT "token_rowid" FROM "person_fuzzy_tokens" WHERE ${vault.sql} AND "personId" = ?`, [...vault.params, id])) {
    conn.run(`DELETE FROM "${personFuzzyFtsTable}" WHERE rowid = ?`, [Number(row.token_rowid)])
  }
  conn.run('DELETE FROM "person_fuzzy_tokens" WHERE "vault_id" = ? AND "personId" = ?', [vaultId, id])
  conn.run('DELETE FROM "person_name_keys" WHERE "vault_id" = ? AND "personId" = ?', [vaultId, id])
  conn.run('DELETE FROM "person_emails" WHERE "vault_id" = ? AND "personId" = ?', [vaultId, id])
  conn.run('DELETE FROM "person_merged_ids" WHERE "vault_id" = ? AND "personId" = ?', [vaultId, id])
  conn.run('DELETE FROM "person_tracker_accounts" WHERE "vault_id" = ? AND "personId" = ?', [vaultId, id])
}

export type PersonTrackerAccountRow = { account: string; personId: string }

/** Tracker account keys starting with `prefix` (one tracker site) and the
 *  people holding them, sorted. */
export function queryPersonTrackerAccounts({ conn, scope }: ReadModelDb, prefix: string): PersonTrackerAccountRow[] {
  if (!prefix) return []
  const vaults = vaultScopeSql(scope)
  return conn.all(`SELECT "account", "personId" FROM "person_tracker_accounts" WHERE ${vaults.sql} AND substr("account", 1, ?) = ? ORDER BY "account", "personId"`, [...vaults.params, prefix.length, prefix])
    .map((row) => ({ account: String(row.account), personId: String(row.personId) }))
}

/** People holding `email` (any spelling that normalizes to it), sorted by id. */
export function queryPersonIdsForEmail({ conn, scope }: ReadModelDb, email: string): string[] {
  const normalized = normalizeEmail(email)
  if (!normalized) return []
  const vaults = vaultScopeSql(scope)
  return conn.all(`SELECT "personId" FROM "person_emails" WHERE ${vaults.sql} AND "email" = ? ORDER BY "personId"`, [...vaults.params, normalized])
    .map((row) => String(row.personId))
}

export type PersonEmailRow = { id: string; email: string; isPrimary: boolean }

/** Owners of the given addresses (for write-time "attach, don't duplicate"). */
export function queryPeopleWithEmails({ conn, scope }: ReadModelDb, emails: readonly string[]): PersonEmailRow[] {
  const normalized = [...new Set(emails.map((email) => normalizeEmail(email)).filter(Boolean))]
  if (normalized.length === 0) return []
  const vaults = vaultScopeSql(scope)
  return sqlInList(conn, `SELECT "personId", "email", "isPrimary" FROM "person_emails" WHERE ${vaults.sql} AND "email"`, normalized, { params: vaults.params })
    .map((row) => ({ id: String(row.personId), email: String(row.email), isPrimary: Number(row.isPrimary) === 1 }))
    .sort((left, right) => compareCodePoints(left.id, right.id) || compareCodePoints(left.email, right.email))
}

/** Survivor for each merged-away id that has one. When a stale id appears in
 *  several survivors' `mergedIds` (concurrent merges), the lowest survivor id
 *  wins so every device answers the same. */
export function queryPersonRedirects({ conn, scope }: ReadModelDb, ids: readonly string[]): Record<string, string> {
  const unique = uniqueSorted(ids.filter((id) => personIdPattern.test(id)))
  if (unique.length === 0) return {}
  const vaults = vaultScopeSql(scope)
  const rows = sqlInList(conn, `SELECT "mergedId", MIN("personId") AS "personId" FROM "person_merged_ids" WHERE ${vaults.sql} AND "mergedId"`, unique, { params: vaults.params, suffix: ' GROUP BY "mergedId" ORDER BY "mergedId"' })
  return Object.fromEntries(rows.map((row) => [String(row.mergedId), String(row.personId)]))
}

/** SQL: object_refs row `r` names merged-away id `m.mergedId` from an object other than one of
 *  that id's survivors (whose own `mergedIds` list it), and no live person has that id. */
function staleMergedReferenceSql(refAlias: string, mergedAlias: string) {
  return `${refAlias}."to_id" = ${mergedAlias}."mergedId" AND ${sameVaultSql(refAlias, mergedAlias)}`
    + ` AND NOT EXISTS (SELECT 1 FROM "person_merged_ids" s WHERE ${sameVaultSql('s', refAlias)} AND s."mergedId" = ${refAlias}."to_id" AND s."personId" = ${refAlias}."from_id")`
    + ` AND NOT EXISTS (SELECT 1 FROM "person" p WHERE ${sameVaultSql('p', mergedAlias)} AND p."id" = ${mergedAlias}."mergedId")`
}

export type StaleMergedPersonId = { mergedId: string; personId: string }

/**
 * Merged-away person ids that objects still reference (a note, task or project saved on a
 * device that had not seen the merge, synced afterwards), with the survivor each redirects to
 * (the lowest survivor id when several list it, as `personRedirects` answers): the
 * convergent rewrite pass's work list. Bounded: at most `limit` ids, a walk of the small
 * merged-id table with each candidate checked by index seeks (object_refs by (vault, to_id)).
 */
export function queryStaleMergedPersonIds({ conn, scope }: ReadModelDb, limit: number): StaleMergedPersonId[] {
  const vaults = vaultScopeSql(scope, 'm')
  const bounded = clamp(Math.floor(limit), 1, 500)
  return conn.all(
    `SELECT m."mergedId" AS "mergedId", MIN(m."personId") AS "personId" FROM "person_merged_ids" m WHERE ${vaults.sql}`
      // Only toward a survivor that exists: a rewrite never trades one dangling id for another.
      + ` AND EXISTS (SELECT 1 FROM "person" sp WHERE ${sameVaultSql('sp', 'm')} AND sp."id" = m."personId")`
      + ` AND EXISTS (SELECT 1 FROM "object_refs" r INDEXED BY "${objectRefsToIdIndex}" WHERE ${staleMergedReferenceSql('r', 'm')})`
      + ` GROUP BY m."vault_id", m."mergedId" ORDER BY m."mergedId" LIMIT ?`,
    [...vaults.params, bounded],
  ).map((row) => ({ mergedId: String(row.mergedId), personId: String(row.personId) }))
}

/** How many objects still reference an id merged into `personId` (no live person holds it):
 *  deleting `personId` would leave them dangling, so it blocks the delete. */
export function queryPersonMergedReferrerCount({ conn, scope }: ReadModelDb, personId: string): number {
  if (!personIdPattern.test(personId)) return 0
  const vaults = vaultScopeSql(scope, 'm')
  const row = conn.get(
    `SELECT COUNT(DISTINCT r."vault_id" || char(0) || r."from_id") AS "count" FROM "person_merged_ids" m JOIN "object_refs" r ON ${staleMergedReferenceSql('r', 'm')} WHERE ${vaults.sql} AND m."personId" = ?`,
    [...vaults.params, personId],
  )
  return Number(row?.count ?? 0)
}

export type PersonCandidateRow = {
  id: string
  firstName: string
  lastName: string
  /** Normalized, the primary address first. */
  emails: string[]
  favorite: boolean
  archived: boolean
  createdAt: string
  updatedAt: string
}

/** The candidate columns of person row `alias`, its addresses primary first (a covering-index walk). */
function personCandidateColumnsSql(alias: string) {
  return `${alias}."id", ${alias}."firstName", ${alias}."lastName", ${alias}."favorite", ${alias}."archived", ${alias}."createdAt", ${alias}."updatedAt", (SELECT GROUP_CONCAT(e."email", ' ' ORDER BY e."isPrimary" DESC, e."email") FROM "person_emails" e WHERE ${sameVaultSql('e', alias)} AND e."personId" = ${alias}."id") AS "emails"`
}

function personCandidateRows(rows: readonly Record<string, unknown>[]): PersonCandidateRow[] {
  return rows.map((row) => ({
    id: String(row.id),
    firstName: scalarText(row.firstName),
    lastName: scalarText(row.lastName),
    emails: scalarText(row.emails).split(' ').filter(Boolean),
    favorite: Number(row.favorite) === 1,
    archived: Number(row.archived) === 1,
    createdAt: scalarText(row.createdAt),
    updatedAt: scalarText(row.updatedAt),
  }))
}

/** The given people (those that exist), sorted by id: the by-id answer the person directory
 *  overlays its loaded records on. */
export function queryPersonCandidatesByIds({ conn, scope }: ReadModelDb, ids: readonly string[]): PersonCandidateRow[] {
  const unique = uniqueSorted(ids.filter((id) => typeof id === 'string' && id !== ''))
  const vaults = vaultScopeSql(scope, 'p')
  return personCandidateRows(sqlInList(conn, `SELECT ${personCandidateColumnsSql('p')} FROM "person" p WHERE ${vaults.sql} AND p."id"`, unique, { params: vaults.params, suffix: ' ORDER BY p."id"' }))
}

/** At most this many people per name step (an ambiguous answer lists at most this many ids). */
export const personNameMatchLimit = 100
/** At most this many fuzzy candidates are answered: the people within the edit distance,
 *  closest first, favourites first among equals (so the fuzzy step's favourite tie-break
 *  answers the same). */
export const personFuzzyCandidateLimit = 200
/** At most this many trigram-matched tokens are measured (those sharing the most trigrams). */
const personFuzzyTokenScanLimit = 2000
/** Longer folded queries take no fuzzy step (a token within distance 2 would be 98+ characters,
 *  and each trigram is one term of the lookup's compound SELECT, which SQLite bounds). */
const personFuzzyQueryMaxLength = 100

/** What the resolver's name steps can match, per step (personResolver.ts): the exact
 *  full-name and first-name matches always; the prefix matches only when neither exact
 *  step matched (2+ characters); the fuzzy candidates (people with a token close enough
 *  to measure) only when no prefix matched either (3+ characters). */
export type PersonNameMatches = {
  name: PersonCandidateRow[]
  firstName: PersonCandidateRow[]
  prefix: PersonCandidateRow[]
  fuzzy: PersonCandidateRow[]
}

/**
 * The people the resolver's name steps can pick for `text`, from the stored folded keys
 * (never the whole person table): `name` and `firstName` are indexed equality lookups,
 * `prefix` a range of the `token` keys, `fuzzy` the people whose fuzzy tokens share at
 * least the q-gram lemma's number of padded trigrams with the query and have a length
 * within the edit distance. Each step is bounded (`personNameMatchLimit`,
 * `personFuzzyCandidateLimit`). The resolver run over these rows answers what it answers
 * over the whole directory (src/app/personResolverParity.test.ts).
 */
export function queryPersonNameMatches(db: ReadModelDb, text: string): PersonNameMatches {
  const matches: PersonNameMatches = { name: [], firstName: [], prefix: [], fuzzy: [] }
  const query = foldPersonText(String(text ?? ''))
  if (!query) return matches
  matches.name = peopleWithNameKey(db, fullNameKey, query)
  matches.firstName = peopleWithNameKey(db, firstNameKey, query)
  if (matches.name.length > 0 || matches.firstName.length > 0) return matches
  const length = Array.from(query).length
  if (length >= 2) matches.prefix = peopleWithNameTokenPrefix(db, query)
  if (matches.prefix.length > 0) return matches
  if (length >= 3 && length <= personFuzzyQueryMaxLength) matches.fuzzy = fuzzyPersonCandidates(db, query, length)
  return matches
}

function peopleWithNameKey({ conn, scope }: ReadModelDb, keyKind: string, key: string): PersonCandidateRow[] {
  const vaults = vaultScopeSql(scope, 'k')
  return personCandidateRows(conn.all(
    `SELECT ${personCandidateColumnsSql('p')} FROM "person_name_keys" k JOIN "person" p ON ${sameVaultSql('p', 'k')} AND p."id" = k."personId" WHERE ${vaults.sql} AND k."kind" = ? AND k."key" = ? ORDER BY k."personId" LIMIT ?`,
    [...vaults.params, keyKind, key, personNameMatchLimit],
  ))
}

/** Every string starting with `prefix` sorts at or after it and before this bound (BINARY
 *  collation compares UTF-8 bytes, which keeps code point order; U+10FFFF is the last). */
const lastCodePoint = String.fromCodePoint(0x10ffff)

function prefixUpperBound(prefix: string) {
  return `${prefix}${lastCodePoint}`
}

function peopleWithNameTokenPrefix({ conn, scope }: ReadModelDb, prefix: string): PersonCandidateRow[] {
  const vaults = vaultScopeSql(scope, 'k')
  return personCandidateRows(conn.all(
    `SELECT ${personCandidateColumnsSql('p')} FROM (SELECT DISTINCT k."vault_id", k."personId" FROM "person_name_keys" k WHERE ${vaults.sql} AND k."kind" IN (${placeholders(nameTokenKeys)}) AND k."key" >= ? AND k."key" < ? ORDER BY +k."personId" LIMIT ?) m JOIN "person" p ON ${sameVaultSql('p', 'm')} AND p."id" = m."personId" ORDER BY p."id"`,
    [...vaults.params, ...nameTokenKeys, prefix, prefixUpperBound(prefix), personNameMatchLimit],
  ))
}

/**
 * Fuzzy candidates by the q-gram lemma: padded with two sentinels on each side, a query of
 * n code points has n + 2 trigrams, and each edit destroys at most 3 of them, so a token
 * within edit distance d shares at least n + 2 − 3d of them (2 or more for every n and d
 * the resolver uses). Counted per distinct trigram, so the bound is divided by the largest
 * repeat count of a query trigram. Lengths outside n ± d cannot be within distance d. The
 * matched tokens (at most `personFuzzyTokenScanLimit`, most shared trigrams first) are
 * measured with the resolver's own edit distance; the people within d are answered
 * (at most `personFuzzyCandidateLimit`, closest and favourites first).
 */
function fuzzyPersonCandidates(db: ReadModelDb, query: string, length: number): PersonCandidateRow[] {
  const { conn, scope } = db
  const maxDistance = personFuzzyMaxDistance(length)
  const padded = paddedFuzzyCodePoints(query)
  const counts = new Map<string, number>()
  for (let start = 0; start + 3 <= padded.length; start += 1) {
    const gram = padded.slice(start, start + 3).join('')
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  const grams = [...counts.keys()]
  const threshold = Math.max(1, Math.ceil((length + 2 - 3 * maxDistance) / Math.max(...counts.values())))
  const vaults = vaultScopeSql(scope, 't')
  const matches = grams.map(() => `SELECT rowid AS "rid" FROM "${personFuzzyFtsTable}" WHERE "${personFuzzyFtsTable}" MATCH ?`).join(' UNION ALL ')
  const personIds = conn.all(
    `SELECT DISTINCT t."personId" FROM (SELECT g."rid", COUNT(*) AS "hits" FROM (${matches}) g GROUP BY g."rid" HAVING COUNT(*) >= ?) c CROSS JOIN "person_fuzzy_tokens" t ON t."token_rowid" = c."rid" WHERE ${vaults.sql} AND t."length" BETWEEN ? AND ? ORDER BY c."hits" DESC, t."personId" LIMIT ?`,
    [...grams.map((gram) => `"${gram.replaceAll('"', '""')}"`), threshold, ...vaults.params, length - maxDistance, length + maxDistance, personFuzzyTokenScanLimit],
  ).map((row) => String(row.personId))
  // Measured like the fuzzy step measures them: every fuzzy token of the person's row.
  const distances = new Map<string, number>()
  const people = queryPersonCandidatesByIds(db, personIds).filter((person) => {
    const distance = Math.min(...personFuzzyTokens(person).map((token) => personEditDistance(query, token)))
    distances.set(person.id, distance)
    return distance <= maxDistance
  })
  return people
    .sort((left, right) => (distances.get(left.id) ?? 0) - (distances.get(right.id) ?? 0) || Number(right.favorite) - Number(left.favorite) || (left.id < right.id ? -1 : 1))
    .slice(0, personFuzzyCandidateLimit)
    .sort((left, right) => (left.id < right.id ? -1 : 1))
}

/**
 * The people holding each folded full name (`foldPersonText`) of `names`, keyed by that
 * folded name, ids sorted, at most `personNameMatchLimit` per name: same-name detection
 * (a label carries the email or id when another person has the name) and the person
 * panel's "others are named …" note. Names nobody holds are absent.
 */
export function queryPersonFullNameHolders({ conn, scope }: ReadModelDb, names: readonly string[]): Record<string, string[]> {
  const keys = uniqueSorted(names.map((name) => foldPersonText(String(name ?? ''))).filter(Boolean))
  const holders: Record<string, string[]> = {}
  const vaults = vaultScopeSql(scope, 'k')
  for (const chunk of sqlInListChunks(keys)) {
    const rows = sqlInList(conn, `SELECT k."key", k."personId" FROM "person_name_keys" k WHERE ${vaults.sql} AND k."kind" = ? AND k."key"`, chunk, {
      params: [...vaults.params, fullNameKey],
      suffix: ' ORDER BY k."key", k."personId" LIMIT ?',
      suffixParams: [chunk.length * personNameMatchLimit],
    })
    for (const row of rows) {
      const ids = holders[String(row.key)] ?? (holders[String(row.key)] = [])
      if (ids.length < personNameMatchLimit) ids.push(String(row.personId))
    }
  }
  return holders
}

/**
 * The people `text` mentions (`query_people`, peopleContext.ts): by an address in it or a
 * whole name word, sorted by folded full name then id, at most `limit`.
 */
export function queryPeopleMentionedIn({ conn, scope }: ReadModelDb, text: string, limit: number): PersonCandidateRow[] {
  const keys = peopleMentionKeys(String(text ?? ''))
  const emails = keys.emails
  // Name words are 2+ characters (personNameWords), so a shorter word mentions nobody.
  const words = keys.words.filter((word) => word.length >= 2)
  if ((emails.length === 0 && words.length === 0) || limit <= 0) return []
  const wordVaults = vaultScopeSql(scope, 'k')
  const emailVaults = vaultScopeSql(scope, 'x')
  // One statement per chunk of words or addresses, so no statement binds more than a chunk (PF3,
  // the 32,766 variable limit and the smaller one of the iOS system SQLite): each answers its
  // best `limit` people, and the merge below keeps the best `limit` of them all.
  const sources = [
    ...sqlInListChunks(words).map((chunk) => ({ sql: `SELECT k."vault_id", k."personId" FROM "person_name_keys" k WHERE ${wordVaults.sql} AND k."kind" IN (${placeholders(nameWordKeys)}) AND k."key" IN (${placeholders(chunk)})`, params: [...wordVaults.params, ...nameWordKeys, ...chunk] })),
    ...sqlInListChunks(emails).map((chunk) => ({ sql: `SELECT x."vault_id", x."personId" FROM "person_emails" x WHERE ${emailVaults.sql} AND x."email" IN (${placeholders(chunk)})`, params: [...emailVaults.params, ...chunk] })),
  ]
  const candidates = new Map<string, { sortKey: string; row: Record<string, unknown> }>()
  for (const source of sources) {
    const rows = conn.all(
      `SELECT ${personCandidateColumnsSql('p')}, p."vault_id" AS "vaultId", f."key" AS "sortKey" FROM "person" p JOIN "person_name_keys" f ON ${sameVaultSql('f', 'p')} AND f."kind" = ? AND f."personId" = p."id" WHERE (p."vault_id", p."id") IN (${source.sql}) ORDER BY f."key", p."id" LIMIT ?`,
      [fullNameKey, ...source.params, limit],
    )
    for (const row of rows) candidates.set(`${String(row.vaultId)}\u0000${String(row.id)}`, { sortKey: String(row.sortKey), row })
  }
  const best = [...candidates.values()].sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : String(a.row.id) < String(b.row.id) ? -1 : String(a.row.id) > String(b.row.id) ? 1 : 0))
  return personCandidateRows(best.slice(0, limit).map((candidate) => candidate.row))
}

/** The first `limit` people, favourites first, then by folded full name and id (the order an
 *  empty `query_people` query lists everyone in): the few favourites, then a walk of the
 *  full-name key index in order that stops at the page (no sort of the whole person table). */
export function queryPersonContextPage({ conn, scope }: ReadModelDb, limit: number): PersonCandidateRow[] {
  if (limit <= 0) return []
  const favoriteVaults = vaultScopeSql(scope, 'p')
  const favorites = personCandidateRows(conn.all(
    `SELECT ${personCandidateColumnsSql('p')} FROM "person" p CROSS JOIN "person_name_keys" f ON ${sameVaultSql('f', 'p')} AND f."personId" = p."id" AND f."kind" = ? WHERE ${favoriteVaults.sql} AND p."favorite" = 1 ORDER BY f."key", f."personId" LIMIT ?`,
    [fullNameKey, ...favoriteVaults.params, limit],
  ))
  if (favorites.length >= limit) return favorites
  const vaults = vaultScopeSql(scope, 'f')
  return [...favorites, ...personCandidateRows(conn.all(
    `SELECT ${personCandidateColumnsSql('p')} FROM "person_name_keys" f CROSS JOIN "person" p ON ${sameVaultSql('p', 'f')} AND p."id" = f."personId" WHERE ${vaults.sql} AND f."kind" = ? AND p."favorite" IS NOT 1 ORDER BY f."key", f."personId" LIMIT ?`,
    [...vaults.params, fullNameKey, limit - favorites.length],
  ))]
}

/**
 * Every indexed person, sorted by id — only for the task-eval prompts' people roster, which
 * the eval harness renders synchronously (subscribed while an eval panel is open) and a
 * scheduled run reads once when it builds its prompt. Pickers search the read model, and
 * name matching never reads it (the bounded queries above answer it);
 * `noBroadScanGuards.test.ts` allows this whole-table read for that caller only.
 */
export function queryPersonRoster({ conn, scope }: ReadModelDb): PersonCandidateRow[] {
  const vaults = vaultScopeSql(scope, 'p')
  return personCandidateRows(conn.all(`SELECT ${personCandidateColumnsSql('p')} FROM "person" p WHERE ${vaults.sql} ORDER BY p."id"`, vaults.params))
}

/** Person's side tables: emails, tracker accounts, merged ids, name keys and fuzzy tokens. */
export const personIndexExtras = {
  schemaSql: personIndexSchemaSql,
  upsert: upsertPersonIndexRows,
  remove: deletePersonIndexRows,
} satisfies IndexExtras
