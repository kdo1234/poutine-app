// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { learnPythonCompletionSource, namespaceFor } from './pythonCompletion'

/** Runs the source with the cursor at `|` in `doc`. */
function complete(docWithCursor: string, explicit = false) {
  const pos = docWithCursor.indexOf('|')
  const doc = docWithCursor.replace('|', '')
  const state = EditorState.create({ doc })
  const result = learnPythonCompletionSource(new CompletionContext(state, pos, explicit))
  return result ? { from: result.from, labels: result.options.map((option) => option.label) } : null
}

describe('learnPythonCompletionSource', () => {
  it('completes torch.* from the supported list only', () => {
    const result = complete('x = torch.so|')
    expect(result?.from).toBe('x = torch.'.length)
    expect(result?.labels).toContain('softmax')
    expect(result?.labels).toContain('zeros')
    expect(result?.labels).not.toContain('fft')
    expect(result?.labels).not.toContain('install')
  })

  it('completes torch.nn / nn and torch.nn.functional / F', () => {
    expect(complete('nn.|')?.labels).toEqual(expect.arrayContaining(['Linear', 'Embedding']))
    expect(complete('torch.nn.|')?.labels).toContain('Linear')
    expect(complete('F.|')?.labels).toEqual(expect.arrayContaining(['softmax', 'cross_entropy']))
    expect(complete('torch.nn.functional.re|')?.labels).toContain('relu')
    expect(complete('F.|')?.labels).not.toContain('Linear')
  })

  it('completes Tensor methods after any other name or a call', () => {
    const afterName = complete('logits.vi|')
    expect(afterName?.from).toBe('logits.'.length)
    expect(afterName?.labels).toEqual(expect.arrayContaining(['view', 'shape', 'softmax', 'transpose']))
    expect(afterName?.labels).not.toContain('expand')
    expect(complete('torch.ones(2, 3).|')?.labels).toContain('sum')
    expect(complete('xs[0].|')?.labels).toContain('item')
  })

  it('completes lab helpers', () => {
    expect(complete('lab.|')?.labels).toEqual(['show', 'plot', 'attn', 'graph', 'tokens', 'snapshot'])
  })

  it('offers the namespaces for a bare word', () => {
    expect(complete('to|')?.labels).toEqual(['torch', 'nn', 'F', 'lab'])
    expect(complete('x = |')).toBeNull()
    expect(complete('x = |', true)?.labels).toContain('torch')
  })

  it('stays quiet in comments and strings', () => {
    expect(complete('# torch.|')).toBeNull()
    expect(complete('print("torch.|')).toBeNull()
    expect(complete("s = 'it\\'s torch.|")).toBeNull()
    expect(complete('print("done"); torch.|')?.labels).toContain('ones')
  })
})

describe('namespaceFor', () => {
  it('maps the lessons’ aliases', () => {
    expect(namespaceFor('torch')).toBe('torch')
    expect(namespaceFor('nn')).toBe('torch.nn')
    expect(namespaceFor('nn.functional')).toBe('torch.nn.functional')
    expect(namespaceFor('F')).toBe('torch.nn.functional')
    expect(namespaceFor('self.proj')).toBe('Tensor')
  })
})
