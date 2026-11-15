import type { SessionDocument } from '../domain/types'
import { nowDate } from '../domain/dateKeys'

const time = nowDate().toISOString()

export const emptySession: SessionDocument = {
  id: 'local-empty-session',
  title: 'No session selected',
  createdAt: time,
  updatedAt: time,
  tags: [],
  things: [],
  raw: '',
}
