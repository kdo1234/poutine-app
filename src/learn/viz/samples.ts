/**
 * Representative sample specs for every primitive, reused by the gallery
 * and by tests so both stay in sync with the contract in `spec.ts`.
 *
 * `SAMPLE_SNAPSHOTS`/`sampleResolveSnapshot` are small, hand-written stand-ins
 * for the real bundled snapshots (design doc §10.3) — the content lane is
 * still producing `packs/ai/content/snapshots/*.json`, so tests and the
 * gallery use this embedded data instead of reading those files.
 */

import type { VizSpec } from './spec'
import type { ResolveSnapshot } from './resolver'

export const SAMPLE_SPECS: Record<string, VizSpec[]> = {
  distribution: [
    {
      primitive: 'distribution',
      params: {
        labels: ['cat', 'dog', 'car'],
        logits: [2.0, 1.0, 0.1],
        controls: ['temperature', 'topk', 'topp'],
      },
    },
    {
      primitive: 'distribution',
      params: {
        labels: ['the', 'a', 'an', 'this'],
        probs: [0.55, 0.25, 0.15, 0.05],
        highlight: 0,
      },
    },
    {
      // v8: reads the bundled next-token snapshot (§10.3) — needs a `resolveSnapshot` (see `sampleResolveSnapshot`).
      primitive: 'distribution',
      params: { source: 'snapshot:next-token:0', controls: ['temperature'] },
    },
  ],

  matrix: [
    {
      primitive: 'matrix',
      params: {
        data: [
          [1, 0, 0, 0],
          [0.4, 0.6, 0, 0],
          [0.2, 0.3, 0.5, 0],
          [0.1, 0.2, 0.3, 0.4],
        ],
        rowLabels: ['tok0', 'tok1', 'tok2', 'tok3'],
        colLabels: ['tok0', 'tok1', 'tok2', 'tok3'],
        mask: 'causal',
        caption: 'Attention weights, layer 0 head 0',
      },
    },
    {
      primitive: 'matrix',
      params: {
        data: [
          [0.1, -0.2, 0.3],
          [-0.4, 0.5, -0.1],
        ],
        diverging: true,
        caption: 'A small weight matrix',
      },
    },
    {
      // v8: reads the bundled attention snapshot (§10.3) — needs a `resolveSnapshot` (see `sampleResolveSnapshot`).
      primitive: 'matrix',
      params: { source: 'snapshot:attention:0:0', mask: 'causal', caption: 'Attention weights from the attention snapshot, layer 0 head 0' },
    },
  ],

  shape: [
    {
      primitive: 'shape',
      params: {
        tensors: [
          { name: 'x', shape: ['B', 'T', 'C'], dims: ['B', 'T', 'C'] },
          { name: 'W', shape: ['C', 4], dims: ['C', 'D'] },
          { name: 'y', shape: ['B', 'T', 4], dims: ['B', 'T', 'D'] },
        ],
        op: 'matmul',
      },
    },
    {
      primitive: 'shape',
      params: {
        tensors: [
          { name: 'x', shape: ['B', 'T', 'nh', 'hs'], dims: ['B', 'T', 'nh', 'hs'] },
          { name: 'x.transpose(1,2)', shape: ['B', 'nh', 'T', 'hs'], dims: ['B', 'nh', 'T', 'hs'] },
        ],
        op: 'transpose',
      },
    },
  ],

  line: [
    {
      primitive: 'line',
      params: {
        fn: 'gelu',
        xRange: [-5, 5],
      },
    },
    {
      primitive: 'line',
      params: {
        fn: 'lr-cosine-warmup',
        xRange: [0, 100],
        controls: ['warmup'],
        fnParams: { warmup: 10, totalSteps: 100, maxLr: 1, minLr: 0 },
      },
    },
  ],

  graph: [
    {
      primitive: 'graph',
      params: {
        nodes: [
          { id: 'a', label: 'a', value: 2 },
          { id: 'b', label: 'b', value: 3 },
          { id: 'c', label: 'a*b', value: 6 },
        ],
        edges: [
          { from: 'a', to: 'c', op: '*' },
          { from: 'b', to: 'c', op: '*' },
        ],
        stepper: 'forward',
      },
    },
    {
      primitive: 'graph',
      params: {
        nodes: [
          { id: 'x', label: 'x', value: 2, grad: 1 },
          { id: 'y', label: 'x^2', value: 4, grad: 1 },
          { id: 'z', label: 'y+1', value: 5, grad: 1 },
        ],
        edges: [
          { from: 'x', to: 'y', op: 'sqr' },
          { from: 'y', to: 'z', op: '+1' },
        ],
        stepper: 'backward',
      },
    },
  ],

  tokens: [
    {
      primitive: 'tokens',
      params: { mode: 'bytes', text: 'poutine' },
    },
    {
      primitive: 'tokens',
      params: {
        mode: 'batch',
        tokens: ['The', 'cat', 'sat', 'on', 'the', 'mat', '.'],
        blockSize: 3,
        batchSize: 2,
      },
    },
  ],

  bespoke: [
    {
      bespoke: 'bpe-stepper',
      params: { text: 'aaabdaaabac' },
    },
    {
      bespoke: 'bpe-stepper',
      params: { text: 'low lower lowest', merges: 4 },
    },
    {
      bespoke: 'attention-explorer',
      params: { layer: 0, head: 0, text: 'the cat sat on the mat' },
    },
    {
      bespoke: 'attention-explorer',
      params: { layer: 2, head: 3 },
    },
    {
      bespoke: 'backprop-stepper',
      params: { expression: 'a*b+c', values: { a: 2, b: -3, c: 10 } },
    },
    {
      bespoke: 'backprop-stepper',
      params: { expression: '(a+b)*(a-b)' },
    },
    {
      bespoke: 'kv-cache',
      params: { tokens: ['The', 'cat', 'sat', 'on', 'the', 'mat'], nHead: 4, headDim: 8 },
    },
    {
      bespoke: 'kv-cache',
      params: {},
    },
    {
      bespoke: 'dot-arrows',
      params: { a: [3, 1], b: [1, 3] },
    },
    {
      bespoke: 'dot-arrows',
      params: { a: [2, 0], b: [-2, 0.5] },
    },
    {
      bespoke: 'descent-bowl',
      params: { start: -4, stepSize: 0.2 },
    },
    {
      bespoke: 'descent-bowl',
      params: {},
    },
    {
      bespoke: 'optimizer-race',
      params: { start: [-3, 2] },
    },
    {
      bespoke: 'optimizer-race',
      params: {},
    },
    {
      bespoke: 'rotating-vector',
      params: { frequency: 0.35, offset: 3 },
    },
    {
      bespoke: 'rotating-vector',
      params: {},
    },
    {
      bespoke: 'moe-router',
      params: { topK: 2, nTokens: 6, nExperts: 8 },
    },
    {
      bespoke: 'moe-router',
      params: { topK: 1 },
    },
    {
      bespoke: 'latent-cache',
      params: { seqLen: 8, maxSeqLen: 64, nHead: 4, headDim: 8, latentDim: 16 },
    },
    {
      bespoke: 'latent-cache',
      params: {},
    },
    {
      bespoke: 'speculative-draft',
      params: { k: 4, acceptanceRate: 0.6 },
    },
    {
      bespoke: 'speculative-draft',
      params: {},
    },
    {
      // v8: reads the bundled attention snapshot (§10.3) — needs a `resolveSnapshot` (see `sampleResolveSnapshot`).
      bespoke: 'attention-explorer',
      params: {},
    },
    {
      // v8: reads the bundled token-map snapshot — needs a `resolveSnapshot`.
      bespoke: 'token-map',
      params: { trained: true },
    },
    {
      bespoke: 'token-map',
      params: { trained: false },
    },
    {
      // v8: reads the bundled logit-lens snapshot — needs a `resolveSnapshot`.
      bespoke: 'logit-lens',
      params: {},
    },
    // v9 "Beyond text" trail (PLAN.md §15.4)
    { bespoke: 'patch-grid', params: { size: 8, patch: 2 } },
    { bespoke: 'codebook', params: { mode: 'nearest', entries: [[0, 0], [1, 0], [0, 1]], latent: [0.8, 0.3] } },
    { bespoke: 'codebook', params: { mode: 'residual', value: 0.8 } },
    { bespoke: 'similarity-grid', params: {} },
    { bespoke: 'denoise-2d', params: {} },
    { bespoke: 'denoise-2d', params: { guidance: true, scale: 3 } },
    { bespoke: 'spectrogram-builder', params: { k1: 2, k2: 5 } },
    { bespoke: 'spacetime-patches', params: { framesPerBox: 2, patch: 4 } },
    { bespoke: 'gridworld', params: { mode: 'imagine', slipAt: 1 } },
    { bespoke: 'gridworld', params: { mode: 'frames' } },
  ],
}

/**
 * Small, hand-written stand-ins for the real bundled snapshots (§10.3),
 * shaped exactly like `packs/ai/content/snapshots/*.json` will be, but far
 * smaller. Used by the gallery and by component tests via
 * `sampleResolveSnapshot` — never read from disk.
 */
const SAMPLE_SNAPSHOTS: Record<string, unknown> = {
  attention: {
    provenance: { model: 'sample', capturedAt: '2026-01-01' },
    prompt: 'the cat sat on the mat',
    tokens: ['the', 'cat', 'sat', 'on', 'the', 'mat'],
    layers: [
      {
        heads: [
          [
            [1, 0, 0, 0, 0, 0],
            [0.4, 0.6, 0, 0, 0, 0],
            [0.2, 0.3, 0.5, 0, 0, 0],
            [0.1, 0.2, 0.3, 0.4, 0, 0],
            [0.1, 0.1, 0.2, 0.2, 0.4, 0],
            [0.05, 0.1, 0.15, 0.2, 0.2, 0.3],
          ],
        ],
      },
      {
        heads: [
          [
            [1, 0, 0, 0, 0, 0],
            [0.1, 0.9, 0, 0, 0, 0],
            [0.3, 0.3, 0.4, 0, 0, 0],
            [0.1, 0.1, 0.1, 0.7, 0, 0],
            [0.05, 0.05, 0.1, 0.1, 0.7, 0],
            [0.05, 0.05, 0.1, 0.1, 0.2, 0.5],
          ],
        ],
      },
    ],
  },

  'token-map': {
    provenance: { model: 'sample', capturedAt: '2026-01-01' },
    untrained: [
      { text: 'cat', x: 0.1, y: 0.8 },
      { text: 'dog', x: -0.4, y: 0.2 },
      { text: 'king', x: 0.6, y: -0.3 },
      { text: 'queen', x: -0.7, y: 0.5 },
      { text: 'run', x: 0.2, y: 0.1 },
      { text: 'walk', x: -0.2, y: -0.6 },
      { text: 'red', x: 0.5, y: 0.5 },
      { text: 'blue', x: -0.5, y: -0.2 },
      { text: 'happy', x: 0.3, y: -0.8 },
      { text: 'sad', x: -0.1, y: 0.7 },
    ],
    trained: [
      { text: 'cat', x: 0.6, y: 0.65 },
      { text: 'dog', x: 0.65, y: 0.6 },
      { text: 'king', x: -0.5, y: 0.5 },
      { text: 'queen', x: -0.55, y: 0.55 },
      { text: 'run', x: 0.5, y: -0.5 },
      { text: 'walk', x: 0.55, y: -0.45 },
      { text: 'red', x: -0.6, y: -0.5 },
      { text: 'blue', x: -0.65, y: -0.55 },
      { text: 'happy', x: 0.1, y: 0.1 },
      { text: 'sad', x: 0.15, y: 0.05 },
    ],
  },

  positions: {
    provenance: { model: 'sample', capturedAt: '2026-01-01' },
    similarity: [
      [1, 0.8, 0.5, 0.2],
      [0.8, 1, 0.8, 0.5],
      [0.5, 0.8, 1, 0.8],
      [0.2, 0.5, 0.8, 1],
    ],
  },

  'next-token': {
    provenance: { model: 'sample', capturedAt: '2026-01-01' },
    prompts: [
      {
        prompt: 'The cat sat on the',
        top: [
          { token: ' mat', logit: 5.1 },
          { token: ' floor', logit: 3.4 },
          { token: ' couch', logit: 2.8 },
          { token: ' rug', logit: 2.1 },
        ],
      },
      {
        prompt: 'Once upon a',
        top: [
          { token: ' time', logit: 6.2 },
          { token: ' day', logit: 2.0 },
        ],
      },
    ],
  },

  'logit-lens': {
    provenance: { model: 'sample', capturedAt: '2026-01-01' },
    prompt: 'the cat sat',
    tokens: ['the', 'cat', 'sat'],
    layers: [
      {
        top: [
          [{ token: 'a', p: 0.08 }],
          [{ token: 'dog', p: 0.1 }],
          [{ token: 'on', p: 0.09 }],
        ],
      },
      {
        top: [
          [{ token: 'a', p: 0.15 }],
          [{ token: 'sat', p: 0.2 }],
          [{ token: 'down', p: 0.18 }],
        ],
      },
      {
        top: [
          [{ token: 'cat', p: 0.35 }],
          [{ token: 'sat', p: 0.55 }],
          [{ token: 'on', p: 0.5 }],
        ],
      },
    ],
  },
}

/** `ResolveSnapshot` backed by `SAMPLE_SNAPSHOTS` — used by the gallery and by tests. */
export const sampleResolveSnapshot: ResolveSnapshot = (id) => SAMPLE_SNAPSHOTS[id]
