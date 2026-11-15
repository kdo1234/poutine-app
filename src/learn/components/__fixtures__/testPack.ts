import type { LearnPack, PackConcept } from '../../domain/packTypes.ts'

function concept(patch: Partial<PackConcept> & Pick<PackConcept, 'id' | 'order' | 'title' | 'step' | 'phase' | 'depth'>): PackConcept {
  return {
    kind: 'math',
    year: 2000,
    origin: '',
    needs: [],
    aliases: [],
    neededBy: null,
    review: 'approved',
    cards: [],
    exercises: [],
    code: [],
    tier: 'core',
    sentence: `${patch.title} in one sentence.`,
    picture: '',
    how: `Explains ${patch.title}.`,
    workedExample: '',
    nameNote: `- **${patch.id} (term)**: why it is called that.`,
    tryIt: '',
    placeholder: false,
    ...patch,
  }
}

export const testPack: LearnPack = {
  glossary: [],
  snapshots: {},
  steps: [
    { phase: 1, n: 1, title: 'Text to numbers', uses: ['softmax'], recap: { know: 'Scores become probabilities.', open: 'Which earlier tokens matter?' } },
    { phase: 1, n: 2, title: 'Attention', uses: ['attention'] },
  ],
  concepts: [
    concept({
      id: 'softmax',
      order: 1,
      title: 'Softmax',
      step: 1,
      phase: 1,
      depth: 1,
      year: 1990,
      cards: [
        { id: 'c0', type: 'fact', front: 'Who introduced *softmax*, and when?', back: 'A 1990 paper on neural-network outputs.' },
        { id: 'c1', type: 'formula', front: 'softmax(z)_i = ▢', back: '$\\dfrac{e^{z_i}}{\\sum_j e^{z_j}}$' },
        { id: 'c2', type: 'shape', front: '`z` has shape (B, T, V). What is the shape of `torch.softmax(z, dim=-1)`?', back: '(B, T, V)' },
        { id: 'c3', type: 'code', front: "Complete `softmax` so it's numerically stable.", back: 'Subtract the max before exponentiating.', exercise: 'stable-softmax' },
      ],
      exercises: [
        {
          id: 'stable-softmax',
          prompt: 'Make softmax numerically stable.',
          starter: 'def softmax(z):\n    ...  # your code\n',
          solution: 'def softmax(z):\n    z = z - z.max(dim=-1, keepdim=True).values\n    e = torch.exp(z)\n    return e / e.sum(dim=-1, keepdim=True)\n',
          test: 'assert True\n',
        },
      ],
    }),
    concept({ id: 'matmul', order: 2, title: 'Matrix multiplication', step: 2, phase: 1, depth: 2, neededBy: 'attention', year: 1960 }),
    concept({
      id: 'attention',
      order: 3,
      title: 'Scaled dot-product attention',
      step: 2,
      phase: 1,
      depth: 1,
      year: 2017,
      review: 'draft',
      paper: { title: 'Attention Is All You Need', authors: ['Vaswani'], venue: 'NeurIPS', year: 2017 },
    }),
  ],
}
