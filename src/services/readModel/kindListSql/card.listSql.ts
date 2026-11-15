// Card's list SQL. READ-4: SQL stays under src/services/readModel. Names only card (KIND-2).
import { sameVaultSql } from '../vaultScope'
import { likePrefixParam, tagFilter, pageTags } from '../listSqlHelpers'
import type { ListSqlExtension } from '../listSqlExtensionTypes'

export const cardListSql = {
  emptyDatesFirst: ['dueDate'],
  filters: {
    // M7 (PLAN.md §14.2): a Learn card (sourceId study_…) only counts once its concept has a
    // study object, i.e. the learner has reached the page. Cards are created lazily when a
    // concept is done, so this normally holds already; the clause keeps it true for cards that
    // arrive by sync before their study object does.
    reachedLearnCardsOnly: (value, { alias }) => value ? { where: `(${alias}."sourceId" IS NULL OR ${alias}."sourceId" NOT LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM "study" st WHERE ${sameVaultSql('st', alias)} AND st."id" = ${alias}."sourceId"))`, params: [likePrefixParam('study_')] } : undefined,
    sourceIdPrefix: (value, { alias }) => typeof value === 'string' && value ? { where: `${alias}."sourceId" LIKE ? ESCAPE '\\'`, params: [likePrefixParam(value)] } : undefined,
    excludeSourceIdPrefix: (value, { alias }) => typeof value === 'string' && value ? { where: `(${alias}."sourceId" IS NULL OR ${alias}."sourceId" NOT LIKE ? ESCAPE '\\')`, params: [likePrefixParam(value)] } : undefined,
    dueOnOrBefore: (value, { alias }) => typeof value === 'string' && value ? { where: `(${alias}."dueDate" = '' OR ${alias}."dueDate" <= ?)`, params: [value] } : undefined,
    dueOn: (value, { alias }) => typeof value === 'string' && value ? { where: `${alias}."dueDate" = ?`, params: [value] } : undefined,
    notBuriedOn: (value, { alias }) => typeof value === 'string' && value ? { where: `(COALESCE(${alias}."buriedUntil", '') = '' OR ${alias}."buriedUntil" <= ?)`, params: [value] } : undefined,
    tag: tagFilter('card'),
  },
  rowFields: (db, rows) => pageTags(db, 'card', rows),
} satisfies ListSqlExtension<'card'>
