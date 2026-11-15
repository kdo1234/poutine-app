import { act, render } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReadModelProvider } from './ReadModelContext'
import { type ReadModelSourcesTransport } from './useReadModel'
import { useReadModelView } from './useReadModelView'
import type { ReadModelChangeListener } from '../../services/readModel/client/types'

// READ-7: the tracked render-time view under a burst of answers — every list of a vault answers
// at once, each in its own port message (a vault switch, a boot, a vault the owner does not hold
// answering `unavailable`). One synchronous whole-tree render per answer, with the owner's other
// effects scheduling their own updates, ran past React's 50 nested updates: React threw
// "Maximum update depth exceeded" inside the next update — a dropped re-render left a list on
// its previous page (the multi-vault "load more" e2e flake).

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

function burstTransport() {
  const pending: Pending[] = []
  const listeners = new Set<ReadModelChangeListener>()
  const transport: ReadModelSourcesTransport = {
    execute: () => new Promise((resolve, reject) => { pending.push({ resolve, reject }) }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setSources: () => undefined,
  }
  return { transport, pending }
}

const macrotask = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

function Owner({ questions, onRender }: { questions: number; onRender: () => void }) {
  const view = useReadModelView()
  onRender()
  const answered = Array.from({ length: questions }, (_, index) => view.state('teamSubteamEdges', { burst: index } as never)).filter((state) => state.status !== 'loading').length
  // An owner's ordinary effect state (the app shell has many): set from what it rendered.
  const [, setSeen] = useState(0)
  useEffect(() => { setSeen(answered) }, [answered])
  return <span data-answered={answered} />
}

afterEach(() => { vi.restoreAllMocks() })

describe('useReadModelView under a burst of answers', () => {
  it('answers arriving one port message each never run past React\'s nested-update limit, and every answer is rendered', async () => {
    const errors: unknown[] = []
    const onError = (event: ErrorEvent) => { errors.push(event.error) }
    window.addEventListener('error', onError)
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args[0]) })
    const { transport, pending } = burstTransport()
    let renders = 0
    const questions = 120
    const { container } = render(
      <ReadModelProvider primaryVaultId="vault_burst" transport={transport}>
        <Owner questions={questions} onRender={() => { renders += 1 }} />
      </ReadModelProvider>,
    )
    await act(async () => { await macrotask() })
    expect(pending).toHaveLength(questions)
    // Each answer in its own task, as port messages arrive.
    await act(async () => {
      for (const [index, request] of pending.entries()) {
        if (index % 2 === 0) request.reject(new Error('The device index has no built index for vault_burst yet.'))
        else request.resolve([])
        await macrotask()
      }
      await macrotask()
    })
    window.removeEventListener('error', onError)
    expect(errors.filter((error) => String((error as Error)?.message ?? error).includes('Maximum update depth'))).toEqual([])
    expect(container.querySelector('span')?.getAttribute('data-answered')).toBe(String(questions))
    expect(renders).toBeGreaterThan(1)
  })
})
