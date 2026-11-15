import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { evaluateRuleExpression } from '../../domain/ruleExpression'
import { taskListRules } from '../../domain/taskListRules'
import type { TaskRecord } from '../../domain/types'
import { nodeTestIndex, sqlRows, testReadModelDb } from '../../test/readModelTestDb'
import { deriveKindSchema } from './schema'
import { upsertReadModelRows } from './indexer'
import { compileRuleSql } from './ruleSql'

const today = '2026-06-15'
// `undefined` is a task with no due date at all (a NULL column), which the evaluator reads as ''.
const dueDates = [undefined, '', '2026-06-10', today, '2026-07-01']

// One task for every status, due-date position, urgent flag and assignee state.
const tasks: TaskRecord[] = ['new', 'open', 'done', 'skipped'].flatMap((status, statusIndex) =>
  dueDates.flatMap((dueDate, dueIndex) =>
    [false, true].map((urgent, urgentIndex) => {
      const task = createBlankObjectRecord('task', {
        id: `task_${statusIndex}${dueIndex}${urgentIndex}`,
        name: 'Task',
        status: status as TaskRecord['status'],
        dueDate: dueDate ?? '',
        urgent,
        assignees: (statusIndex + dueIndex + urgentIndex) % 2 === 0 ? ['person_a'] : [],
      }) as Partial<TaskRecord>
      if (dueDate === undefined) delete task.dueDate
      return task as TaskRecord
    }),
  ),
)

const grammarVectors = [
  'task.dueDate < today', 'task.dueDate <= today', 'task.dueDate > today', 'task.dueDate >= today',
  'task.dueDate != today', "task.dueDate == ''", 'task.urgent != true', '!task.urgent',
]
const expressions = [
  ...Object.values(taskListRules.filters).flatMap((group) => Object.values(group)),
  ...grammarVectors,
]

describe('task-list rules: the SQL compiler answers as the in-memory evaluator does', () => {
  it.each(expressions)('keeps the same tasks for %s', (expression) => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    for (const task of tasks) upsertReadModelRows(db, 'task', task, `task/${task.id}.toml`)
    const expected = tasks.filter((task) => evaluateRuleExpression(expression, { task: { ...task }, today })).map((task) => task.id).sort()
    const compiled = compileRuleSql(expression, { root: 'task', kind: 'task', alias: 't', bindings: { today } })
    const where = compiled ? ` WHERE ${compiled.sql}` : ''
    const rows = sqlRows(db, `SELECT t."id" AS id FROM "${deriveKindSchema('task').tableName}" t${where}`, compiled?.params ?? [])
    expect(rows.map((row) => String(row.id)).sort(), expression).toEqual(expected)
  })
})
