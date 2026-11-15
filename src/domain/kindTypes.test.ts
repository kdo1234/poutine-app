import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }
import { createBlankObjectRecord } from './objectCreation'
import { objectKinds } from './objectKindConfig'
import type { NewRecord, RoutineRecord, TaskRecord } from './types'

// The assignments below are proved by `tsc -b`: an unused @ts-expect-error fails the type check.
describe('generated record types', () => {
  it('routine.modelProvider is the schema values, not the chat providers', () => {
    const provider: RoutineRecord['modelProvider'] = 'azure'
    // @ts-expect-error claude-code is a chat provider, not a routine one
    const chat: RoutineRecord['modelProvider'] = 'claude-code'
    expect([provider, chat]).toEqual(['azure', 'claude-code'])
  })

  it('statusBeforeCheck never holds done', () => {
    const before: Pick<TaskRecord, 'statusBeforeCheck'> = {
      // @ts-expect-error a checked task came from new, open or skipped
      statusBeforeCheck: 'done',
    }
    expect(before.statusBeforeCheck).toBe('done')
  })

  it('a record as read has its defaulted fields; a new one need not', () => {
    const fields = { id: 'task_a', name: 'A', status: 'new' as const, assignees: [], urgent: false, createdAt: 'x', updatedAt: 'x' }
    // @ts-expect-error sequence is filled on read, so a TaskRecord must hold it
    const read: TaskRecord = fields
    const building: NewRecord<'task'> = fields
    expect([read.id, building.id]).toEqual(['task_a', 'task_a'])
  })

  // CFG-fix-5 item 10: a key a record always has is `required` in its interface; one a blank record or a file read can lack is `?`. No `whenEmpty = "absent"` field is a gap:
  // the reader gives an absent empty text or list back as '' or [] (objectYaml.test.ts), so those keys stay required.
  it.each(objectKinds)('%s: every required key of the record type is in a blank record', (kind) => {
    const source = readFileSync(new URL('./kindTypes.generated.ts', import.meta.url), 'utf8')
    const body = new RegExp(`export interface ${kind[0]?.toUpperCase()}${kind.slice(1)}Record extends ObjectBase \\{([\\s\\S]*?)\\n\\}`, 'u').exec(source)?.[1] ?? ''
    const required = [...body.matchAll(/^ {2}(\w+): /gmu)].map((match) => match[1] ?? '')
    const blank = createBlankObjectRecord(kind)
    expect(required.filter((key) => !(key in blank))).toEqual([])
    expect(required.length).toBeGreaterThan(0)
  })
  it('keeps the kinds', () => {
    expect(objectKinds).toEqual(Object.keys(kindsJson.kinds))
  })

  it.each([
    ['src/domain/types.ts', 'src/domain/kindTypes.generated.ts'],
    ['src/services/readModel/types.ts', 'src/services/readModel/kindReadModelTypes.generated.ts'],
  ])('%s re-exports only types %s declares', (hand, generated) => {
    const declared = (text: string) => [...text.matchAll(/^export (?:type|interface) (\w+)/gmu)].map((match) => match[1] ?? '')
    const handText = readFileSync(hand, 'utf8')
    const list = /^export type \{([^}]*)\} from '\.\/kind\w+\.generated'/mu.exec(handText)?.[1] ?? ''
    const reexported = list.split(',').map((name) => name.trim()).filter(Boolean)
    expect(reexported.filter((name) => !declared(readFileSync(generated, 'utf8')).includes(name))).toEqual([])
  })
})
