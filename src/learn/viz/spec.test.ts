// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { validateVizSpec, type VizSpec } from './spec'
import { SAMPLE_SPECS } from './samples'

describe('validateVizSpec: samples', () => {
  for (const [key, specs] of Object.entries(SAMPLE_SPECS)) {
    specs.forEach((spec, i) => {
      it(`accepts ${key} sample #${i}`, () => {
        expect(validateVizSpec(spec)).toEqual([])
      })
    })
  }
})

describe('validateVizSpec: malformed specs', () => {
  it('rejects non-object input', () => {
    expect(validateVizSpec(null)).not.toEqual([])
    expect(validateVizSpec('nope')).not.toEqual([])
    expect(validateVizSpec(42)).not.toEqual([])
  })

  it('rejects a spec with neither primitive nor bespoke', () => {
    expect(validateVizSpec({})).not.toEqual([])
  })

  it('rejects a spec with both primitive and bespoke', () => {
    expect(
      validateVizSpec({ primitive: 'line', bespoke: 'bpe-stepper', params: {} }),
    ).not.toEqual([])
  })

  it('rejects an unknown primitive', () => {
    expect(validateVizSpec({ primitive: 'pie-chart', params: {} })).toEqual([
      expect.stringContaining('unknown primitive'),
    ])
  })

  it('rejects an unknown bespoke id', () => {
    expect(validateVizSpec({ bespoke: 'time-machine' })).toEqual([
      expect.stringContaining('unknown bespoke id'),
    ])
  })

  it('accepts a bespoke id with no params', () => {
    expect(validateVizSpec({ bespoke: 'kv-cache' })).toEqual([])
  })

  describe('distribution', () => {
    it('requires labels', () => {
      const errs = validateVizSpec({ primitive: 'distribution', params: { logits: [1, 2] } })
      expect(errs.some((e) => e.includes('labels'))).toBe(true)
    })

    it('requires logits or probs', () => {
      const errs = validateVizSpec({ primitive: 'distribution', params: { labels: ['a', 'b'] } })
      expect(errs.some((e) => e.includes('logits') || e.includes('probs'))).toBe(true)
    })

    it('rejects mismatched array lengths', () => {
      const errs = validateVizSpec({
        primitive: 'distribution',
        params: { labels: ['a', 'b'], logits: [1, 2, 3] },
      })
      expect(errs.some((e) => e.includes('does not match'))).toBe(true)
    })

    it('rejects an unknown control', () => {
      const errs = validateVizSpec({
        primitive: 'distribution',
        params: { labels: ['a'], probs: [1], controls: ['nonsense'] },
      })
      expect(errs.some((e) => e.includes('unknown control'))).toBe(true)
    })
  })

  describe('matrix', () => {
    it('requires data or source', () => {
      const errs = validateVizSpec({ primitive: 'matrix', params: {} })
      expect(errs.length).toBeGreaterThan(0)
    })

    it('rejects an unknown source', () => {
      const errs = validateVizSpec({ primitive: 'matrix', params: { source: 'model:nonsense' } })
      expect(errs.some((e) => e.includes('unknown source'))).toBe(true)
    })

    it('rejects ragged rows', () => {
      const errs = validateVizSpec({ primitive: 'matrix', params: { data: [[1, 2], [3]] } })
      expect(errs.length).toBeGreaterThan(0)
    })

    it('rejects a mismatched rowLabels length', () => {
      const errs = validateVizSpec({
        primitive: 'matrix',
        params: { data: [[1, 2]], rowLabels: ['a', 'b'] },
      })
      expect(errs.some((e) => e.includes('rowLabels'))).toBe(true)
    })
  })

  describe('shape', () => {
    it('requires a non-empty tensors array', () => {
      expect(validateVizSpec({ primitive: 'shape', params: { tensors: [] } }).length).toBeGreaterThan(0)
    })

    it('rejects an unknown op', () => {
      const errs = validateVizSpec({
        primitive: 'shape',
        params: { tensors: [{ name: 'x', shape: [2, 3] }], op: 'flatten' },
      })
      expect(errs.some((e) => e.includes('unknown op'))).toBe(true)
    })

    it('rejects a dims/shape length mismatch', () => {
      const errs = validateVizSpec({
        primitive: 'shape',
        params: { tensors: [{ name: 'x', shape: [2, 3], dims: ['B'] }] },
      })
      expect(errs.length).toBeGreaterThan(0)
    })
  })

  describe('line', () => {
    it('accepts points or arrows alone and rejects malformed ones (PLAN §21)', () => {
      expect(validateVizSpec({ primitive: 'line', params: { arrows: [{ from: [0, 0], to: [1, 1], label: 'v' }], equalAspect: true } })).toEqual([])
      expect(validateVizSpec({ primitive: 'line', params: { points: [{ x: 1, y: 2, label: 'a' }], axes: { x: 'p' } } })).toEqual([])
      expect(validateVizSpec({ primitive: 'line', params: { arrows: [{ from: [0], to: [1, 1] }] } }).join()).toContain('arrows[0]')
      expect(validateVizSpec({ primitive: 'line', params: { points: [{ x: 'a', y: 2 }] } }).join()).toContain('points[0]')
    })

    it('requires fn or series', () => {
      expect(validateVizSpec({ primitive: 'line', params: {} }).length).toBeGreaterThan(0)
    })

    it('rejects an unknown fn', () => {
      const errs = validateVizSpec({ primitive: 'line', params: { fn: 'cube' } })
      expect(errs.some((e) => e.includes('unknown fn'))).toBe(true)
    })

    it('rejects mismatched series x/y lengths', () => {
      const errs = validateVizSpec({
        primitive: 'line',
        params: { series: [{ label: 's', x: [1, 2, 3], y: [1, 2] }] },
      })
      expect(errs.length).toBeGreaterThan(0)
    })
  })

  describe('graph', () => {
    it('requires nodes and edges', () => {
      expect(validateVizSpec({ primitive: 'graph', params: { nodes: [], edges: [] } }).length).toBeGreaterThan(0)
    })

    it('rejects an edge referencing an unknown node', () => {
      const errs = validateVizSpec({
        primitive: 'graph',
        params: {
          nodes: [{ id: 'a', label: 'a' }],
          edges: [{ from: 'a', to: 'ghost' }],
        },
      })
      expect(errs.some((e) => e.includes('unknown node id'))).toBe(true)
    })

    it('rejects duplicate node ids', () => {
      const errs = validateVizSpec({
        primitive: 'graph',
        params: {
          nodes: [{ id: 'a', label: 'a' }, { id: 'a', label: 'a2' }],
          edges: [{ from: 'a', to: 'a' }],
        },
      })
      expect(errs.some((e) => e.includes('duplicate node id'))).toBe(true)
    })
  })

  describe('bespoke: bpe-stepper', () => {
    it('requires text', () => {
      const errs = validateVizSpec({ bespoke: 'bpe-stepper', params: {} })
      expect(errs.some((e) => e.includes('text'))).toBe(true)
    })

    it('rejects a negative merges cap', () => {
      const errs = validateVizSpec({ bespoke: 'bpe-stepper', params: { text: 'abc', merges: -1 } })
      expect(errs.some((e) => e.includes('merges'))).toBe(true)
    })

    it('accepts text with no merges cap', () => {
      expect(validateVizSpec({ bespoke: 'bpe-stepper', params: { text: 'abc' } })).toEqual([])
    })
  })

  describe('bespoke: attention-explorer', () => {
    it('accepts no params at all (all fields optional)', () => {
      expect(validateVizSpec({ bespoke: 'attention-explorer' })).toEqual([])
    })

    it('rejects an out-of-range layer', () => {
      const errs = validateVizSpec({ bespoke: 'attention-explorer', params: { layer: 4 } })
      expect(errs.some((e) => e.includes('layer'))).toBe(true)
    })

    it('rejects an out-of-range head', () => {
      const errs = validateVizSpec({ bespoke: 'attention-explorer', params: { head: -1 } })
      expect(errs.some((e) => e.includes('head'))).toBe(true)
    })
  })

  describe('bespoke: backprop-stepper', () => {
    it('accepts no params at all', () => {
      expect(validateVizSpec({ bespoke: 'backprop-stepper' })).toEqual([])
    })

    it('rejects an unknown expression', () => {
      const errs = validateVizSpec({ bespoke: 'backprop-stepper', params: { expression: 'a/b' } })
      expect(errs.some((e) => e.includes('expression'))).toBe(true)
    })

    it('rejects non-numeric values', () => {
      const errs = validateVizSpec({
        bespoke: 'backprop-stepper',
        params: { expression: 'a*b+c', values: { a: 'two' } },
      })
      expect(errs.some((e) => e.includes('values'))).toBe(true)
    })
  })

  describe('bespoke: kv-cache', () => {
    it('accepts no params at all', () => {
      expect(validateVizSpec({ bespoke: 'kv-cache' })).toEqual([])
    })

    it('rejects an empty tokens array', () => {
      const errs = validateVizSpec({ bespoke: 'kv-cache', params: { tokens: [] } })
      expect(errs.some((e) => e.includes('tokens'))).toBe(true)
    })

    it('rejects a non-positive nHead', () => {
      const errs = validateVizSpec({ bespoke: 'kv-cache', params: { nHead: 0 } })
      expect(errs.some((e) => e.includes('nHead'))).toBe(true)
    })

    it('rejects a non-integer headDim', () => {
      const errs = validateVizSpec({ bespoke: 'kv-cache', params: { headDim: 8.5 } })
      expect(errs.some((e) => e.includes('headDim'))).toBe(true)
    })
  })

  describe('tokens', () => {
    it('requires a known mode', () => {
      expect(validateVizSpec({ primitive: 'tokens', params: { mode: 'nibbles' } }).length).toBeGreaterThan(0)
    })

    it('requires text or tokens for bytes mode', () => {
      expect(validateVizSpec({ primitive: 'tokens', params: { mode: 'bytes' } }).length).toBeGreaterThan(0)
    })

    it('requires blockSize and batchSize for batch mode', () => {
      const errs = validateVizSpec({ primitive: 'tokens', params: { mode: 'batch', text: 'abc' } })
      expect(errs.some((e) => e.includes('blockSize'))).toBe(true)
      expect(errs.some((e) => e.includes('batchSize'))).toBe(true)
    })
  })

  describe('matrix: snapshot sources (v8)', () => {
    it('accepts snapshot:attention:<layer>:<head>', () => {
      expect(validateVizSpec({ primitive: 'matrix', params: { source: 'snapshot:attention:0:1' } })).toEqual([])
    })

    it('accepts snapshot:positions with no selector', () => {
      expect(validateVizSpec({ primitive: 'matrix', params: { source: 'snapshot:positions' } })).toEqual([])
    })

    it('rejects snapshot:attention with no layer:head selector', () => {
      const errs = validateVizSpec({ primitive: 'matrix', params: { source: 'snapshot:attention' } })
      expect(errs.some((e) => e.includes('selector'))).toBe(true)
    })

    it('rejects snapshot:positions with a selector', () => {
      const errs = validateVizSpec({ primitive: 'matrix', params: { source: 'snapshot:positions:0' } })
      expect(errs.length).toBeGreaterThan(0)
    })

    it('rejects an unknown snapshot id', () => {
      const errs = validateVizSpec({ primitive: 'matrix', params: { source: 'snapshot:nonsense' } })
      expect(errs.some((e) => e.includes('unknown snapshot id'))).toBe(true)
    })

    it('rejects the retired v7 model: sources (PROD-2: no bundled pack uses them)', () => {
      for (const source of ['model:embedding', 'model:position', 'model:attention:0:1']) {
        expect(validateVizSpec({ primitive: 'matrix', params: { source } }).some((e) => e.includes('unknown source')), source).toBe(true)
      }
    })
  })

  describe('distribution: snapshot source (v8)', () => {
    it('accepts snapshot:next-token:<promptIndex> with no labels/logits/probs', () => {
      expect(validateVizSpec({ primitive: 'distribution', params: { source: 'snapshot:next-token:0' } })).toEqual([])
    })

    it('accepts snapshot:next-token with no selector', () => {
      expect(validateVizSpec({ primitive: 'distribution', params: { source: 'snapshot:next-token' } })).toEqual([])
    })

    it('rejects a non-integer prompt index selector', () => {
      const errs = validateVizSpec({ primitive: 'distribution', params: { source: 'snapshot:next-token:abc' } })
      expect(errs.length).toBeGreaterThan(0)
    })

    it('rejects a source pointing at a snapshot other than next-token', () => {
      const errs = validateVizSpec({ primitive: 'distribution', params: { source: 'snapshot:positions' } })
      expect(errs.length).toBeGreaterThan(0)
    })

    it('still requires logits/probs/source when labels are given alone', () => {
      const errs = validateVizSpec({ primitive: 'distribution', params: { labels: ['a', 'b'] } })
      expect(errs.some((e) => e.includes('logits') || e.includes('probs') || e.includes('source'))).toBe(true)
    })
  })

  describe('bespoke: dot-arrows', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'dot-arrows' })).toEqual([])
    })

    it('accepts explicit initial arrows', () => {
      expect(validateVizSpec({ bespoke: 'dot-arrows', params: { a: [1, 2], b: [-1, 3] } })).toEqual([])
    })

    it('rejects a malformed arrow', () => {
      const errs = validateVizSpec({ bespoke: 'dot-arrows', params: { a: [1, 'two'] } })
      expect(errs.some((e) => e.includes('a'))).toBe(true)
    })
  })

  describe('bespoke: descent-bowl', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'descent-bowl' })).toEqual([])
    })

    it('rejects a negative stepSize', () => {
      const errs = validateVizSpec({ bespoke: 'descent-bowl', params: { stepSize: -0.1 } })
      expect(errs.some((e) => e.includes('stepSize'))).toBe(true)
    })
  })

  describe('bespoke: optimizer-race', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'optimizer-race' })).toEqual([])
    })

    it('rejects a malformed start point', () => {
      const errs = validateVizSpec({ bespoke: 'optimizer-race', params: { start: [1] } })
      expect(errs.some((e) => e.includes('start'))).toBe(true)
    })
  })

  describe('bespoke: rotating-vector', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'rotating-vector' })).toEqual([])
    })

    it('rejects a non-positive maxPosition', () => {
      const errs = validateVizSpec({ bespoke: 'rotating-vector', params: { maxPosition: 0 } })
      expect(errs.some((e) => e.includes('maxPosition'))).toBe(true)
    })
  })

  describe('bespoke: moe-router', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'moe-router' })).toEqual([])
    })

    it('rejects a topK outside 1..3', () => {
      const errs = validateVizSpec({ bespoke: 'moe-router', params: { topK: 4 } })
      expect(errs.some((e) => e.includes('topK'))).toBe(true)
    })
  })

  describe('bespoke: latent-cache', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'latent-cache' })).toEqual([])
    })

    it('rejects a non-integer seqLen', () => {
      const errs = validateVizSpec({ bespoke: 'latent-cache', params: { seqLen: 4.5 } })
      expect(errs.some((e) => e.includes('seqLen'))).toBe(true)
    })
  })

  describe('bespoke: speculative-draft', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'speculative-draft' })).toEqual([])
    })

    it('rejects k outside 1..8', () => {
      const errs = validateVizSpec({ bespoke: 'speculative-draft', params: { k: 9 } })
      expect(errs.some((e) => e.includes('k'))).toBe(true)
    })

    it('rejects an acceptanceRate outside 0..1', () => {
      const errs = validateVizSpec({ bespoke: 'speculative-draft', params: { acceptanceRate: 1.5 } })
      expect(errs.some((e) => e.includes('acceptanceRate'))).toBe(true)
    })
  })

  describe('bespoke: token-map', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'token-map' })).toEqual([])
    })

    it('rejects a non-boolean trained', () => {
      const errs = validateVizSpec({ bespoke: 'token-map', params: { trained: 'yes' } })
      expect(errs.some((e) => e.includes('trained'))).toBe(true)
    })
  })

  describe('bespoke: logit-lens', () => {
    it('accepts no params', () => {
      expect(validateVizSpec({ bespoke: 'logit-lens' })).toEqual([])
    })
  })
})

describe('validateVizSpec: typing smoke test', () => {
  it('accepts a value typed as VizSpec', () => {
    const spec: VizSpec = { primitive: 'line', params: { fn: 'relu' } }
    expect(validateVizSpec(spec)).toEqual([])
  })
})
