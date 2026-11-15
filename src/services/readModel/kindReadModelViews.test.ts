import { describe, expect, it } from 'vitest'
import { objectKinds } from '../../domain/objectKindConfig'
import { readModelConfigForKind } from './config'

describe('kind read-model views', () => {
  it("every read-model view is the kind's", () => {
    for (const kind of objectKinds) expect(readModelConfigForKind(kind)?.kind).toBe(kind)
  })
})
