import type { UsageRecord } from './types'
import { createShortId } from './ids'
import { nowDate } from './dateKeys'

export function createUsageRecord(input: Omit<UsageRecord, 'id' | 'createdAt'>): UsageRecord {
  return {
    ...input,
    id: createShortId('usage'),
    createdAt: nowDate().toISOString(),
  }
}
