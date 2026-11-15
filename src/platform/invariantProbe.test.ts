import { describe, expect, it } from 'vitest'
import { emitInvariantProbe, setInvariantProbeSink, type InvariantProbeEvent } from './invariantProbe'

describe('invariant probe', () => {
  it('delivers an event to the sink and stops when the sink is cleared', () => {
    const seen: InvariantProbeEvent[] = []
    setInvariantProbeSink((event) => { seen.push(event) })
    emitInvariantProbe({ type: 'activity', source: 'test' })
    setInvariantProbeSink(null)
    emitInvariantProbe({ type: 'commit', root: '/vault', ok: true })
    expect(seen).toEqual([{ type: 'activity', source: 'test' }])
  })
})
