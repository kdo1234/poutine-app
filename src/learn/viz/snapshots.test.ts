// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { resolveSnapshotDistribution, resolveSnapshotMatrix } from './snapshots'

const ATTENTION = {
  prompt: 'the cat sat',
  tokens: ['the', 'cat', 'sat'],
  layers: [
    { heads: [[[1, 0, 0], [0.4, 0.6, 0], [0.2, 0.3, 0.5]]] },
    { heads: [[[1, 0, 0], [0.1, 0.9, 0], [0.3, 0.3, 0.4]]] },
  ],
}

const POSITIONS = { similarity: [[1, 0.2], [0.2, 1]] }

const NEXT_TOKEN = {
  prompts: [
    { prompt: 'The cat sat on the', top: [{ token: ' mat', logit: 5.1 }, { token: ' rug', logit: 3.2 }] },
    { prompt: 'Once upon a', top: [{ token: ' time', logit: 6.0 }] },
  ],
}

function fakeResolver(snapshots: Record<string, unknown>) {
  return (id: string) => snapshots[id]
}

describe('resolveSnapshotMatrix', () => {
  it('resolves snapshot:attention:<layer>:<head> to a matrix with token labels', () => {
    const result = resolveSnapshotMatrix(fakeResolver({ attention: ATTENTION }), 'snapshot:attention:0:0')
    expect(result).toEqual({
      data: [[1, 0, 0], [0.4, 0.6, 0], [0.2, 0.3, 0.5]],
      rowLabels: ATTENTION.tokens,
      colLabels: ATTENTION.tokens,
    })
  })

  it('resolves a different layer/head', () => {
    const result = resolveSnapshotMatrix(fakeResolver({ attention: ATTENTION }), 'snapshot:attention:1:0')
    expect('data' in result && result.data).toEqual([[1, 0, 0], [0.1, 0.9, 0], [0.3, 0.3, 0.4]])
  })

  it('resolves snapshot:positions to the similarity matrix', () => {
    const result = resolveSnapshotMatrix(fakeResolver({ positions: POSITIONS }), 'snapshot:positions')
    expect(result).toEqual({ data: POSITIONS.similarity })
  })

  it('errors when the snapshot is not available', () => {
    const result = resolveSnapshotMatrix(fakeResolver({}), 'snapshot:attention:0:0')
    expect('error' in result).toBe(true)
  })

  it('errors for an out-of-range layer/head', () => {
    const result = resolveSnapshotMatrix(fakeResolver({ attention: ATTENTION }), 'snapshot:attention:9:9')
    expect('error' in result).toBe(true)
  })

  it('errors for a non-snapshot source', () => {
    const result = resolveSnapshotMatrix(fakeResolver({}), 'model:attention:0:0')
    expect('error' in result).toBe(true)
  })
})

describe('resolveSnapshotDistribution', () => {
  it('resolves snapshot:next-token:<promptIndex> to labels+logits', () => {
    const result = resolveSnapshotDistribution(fakeResolver({ 'next-token': NEXT_TOKEN }), 'snapshot:next-token:0')
    expect(result).toEqual({ labels: [' mat', ' rug'], logits: [5.1, 3.2], prompt: 'The cat sat on the' })
  })

  it('defaults to prompt index 0 with no selector', () => {
    const result = resolveSnapshotDistribution(fakeResolver({ 'next-token': NEXT_TOKEN }), 'snapshot:next-token')
    expect('labels' in result && result.labels).toEqual([' mat', ' rug'])
  })

  it('resolves a different prompt index', () => {
    const result = resolveSnapshotDistribution(fakeResolver({ 'next-token': NEXT_TOKEN }), 'snapshot:next-token:1')
    expect('labels' in result && result.labels).toEqual([' time'])
  })

  it('errors for an out-of-range prompt index', () => {
    const result = resolveSnapshotDistribution(fakeResolver({ 'next-token': NEXT_TOKEN }), 'snapshot:next-token:9')
    expect('error' in result).toBe(true)
  })
})
