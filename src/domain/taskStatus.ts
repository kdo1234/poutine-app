import type { TaskStatus } from './types'

export function isActiveTaskStatus(status: string | undefined): status is Extract<TaskStatus, 'new' | 'open'> {
  return status === 'new' || status === 'open'
}
