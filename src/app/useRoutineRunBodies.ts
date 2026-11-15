import { useEffect, useState } from 'react'
import { reportUiPromiseFailure } from './appNoticeStore'
import type { ObjectRepository } from '../services/objectRepository'
import { markdownTextLines } from '../domain/markdownLineEndings'

/**
 * The bodies of the listed run reports by id (B14: a row's diff against the previous run and a failed
 * run's first error line). Single-object reads of the few reports the panel lists, never a vault scan.
 */
export function useRoutineRunBodies(repository: Pick<ObjectRepository, 'getObject'>, reportIds: readonly string[]): ReadonlyMap<string, string> {
  const [bodies, setBodies] = useState<ReadonlyMap<string, string>>(new Map())
  const key = reportIds.join('\n')
  useEffect(() => {
    let live = true
    const ids = key ? markdownTextLines(key) : []
    void (async () => {
      try {
        const entries = await Promise.all(ids.map(async (id) => {
          const object = await repository.getObject('report', id)
          return [id, object && 'body' in object && typeof object.body === 'string' ? object.body : ''] as const
        }))
        if (live) setBodies(new Map(entries))
      } catch (error) {
        reportUiPromiseFailure(error)
      }
    })()
    return () => { live = false }
  }, [key, repository])
  return bodies
}
