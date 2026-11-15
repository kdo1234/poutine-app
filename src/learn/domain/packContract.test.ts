// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { codeOnly, packSupport, packRequirements, PACK_SCHEMA_VERSION, pythonApiNames, pythonApiUsed } from './packContract'

describe('pythonApiUsed', () => {
  it('qualifies torch, nn, F and lab names and ignores comments and docstrings', () => {
    const source = '"""Uses torch.compile in prose."""\nimport torch\nx = torch.zeros(3)  # torch.fake in a comment\nlayer = nn.Linear(3, 3)\ny = F.softmax(x, dim=0)\nlab.show(y)\nz = torch.nn.functional.relu(x)\n'
    expect(pythonApiUsed([source])).toEqual(['lab.show', 'torch.nn.Linear', 'torch.nn.functional.relu', 'torch.nn.functional.softmax', 'torch.zeros'])
    expect(codeOnly('a = 1  # b\n"""doc"""\n')).not.toContain('b')
  })
})

describe('packRequirements', () => {
  it('collects visuals from pages and cards, and API names from runnable code only', () => {
    const pack = {
      concepts: [{
        viz: { primitive: 'line', params: {} },
        cards: [{ viz: { bespoke: 'kv-cache' } }],
        tryIt: 'print(torch.ones(2))',
        realCode: 'torch.compile(model)',
        exercises: [{ starter: 'def f(): ...', solution: 'def f(): return torch.exp(1)', test: 'assert True' }],
      }],
    } as unknown as Parameters<typeof packRequirements>[0]
    expect(packRequirements(pack, ['lab.plot([1])'])).toEqual({ viz: ['kv-cache', 'line'], pythonApi: ['lab.plot', 'torch.exp', 'torch.ones'] })
  })
})

describe('packSupport', () => {
  const caps = { viz: new Set(['line']), pythonApi: pythonApiNames({ torch: ['ones'], lab: ['plot'] }) }
  it('accepts a pack whose every requirement the app provides', () => {
    expect(packSupport({ schemaVersion: PACK_SCHEMA_VERSION, requires: { viz: ['line'], pythonApi: ['torch.ones', 'lab.plot'] } }, caps)).toEqual({ ok: true, problems: [] })
  })
  it('lists what is missing: format, visuals and Python names', () => {
    const result = packSupport({ schemaVersion: 99, requires: { viz: ['line', 'hologram'], pythonApi: ['torch.ones', 'torch.fft'] } }, caps)
    expect(result.ok).toBe(false)
    expect(result.problems).toEqual(['pack format 99 (this app reads 1)', 'visuals: hologram', 'Python: torch.fft'])
  })
})

describe('pythonApiNames', () => {
  it('reads the supported-API file shape (objects with a name)', () => {
    expect([...pythonApiNames({ torch: [{ name: 'zeros' }], 'torch.nn': ['Linear'] })]).toEqual(['torch.zeros', 'torch.nn.Linear'])
  })
})
