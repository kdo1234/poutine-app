// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { latexOverrideKey, latexToWords } from './mathToWords'

describe('latexToWords', () => {
  it.each([
    ['x_i', 'x i'],
    ['x^2', 'x squared'],
    ['e^x', 'e to the x'],
    ['a/b', 'a over b'],
    ['\\theta', 'theta'],
    ['\\ell = -\\log(p)', 'ell equals minus log of p'],
    ['e^{-0.42} \\approx 0.66', 'e to the minus 0.42 is about 0.66'],
    ['\\partial L / \\partial w', 'partial L over partial w'],
    ["h'(x) = f'(g(x)) \\cdot g'(x)", 'h prime of x equals f prime of g of x, times g prime of x'],
    ['\\sum_{i=1}^{n} x_i', 'the sum, for i from 1 to n, of x i'],
    ['y = x W^\\top + b', 'y equals x times W transpose plus b'],
    ['\\mathrm{softmax}(z)_i = \\frac{e^{z_i}}{\\sum_j e^{z_j}}', 'entry i of softmax of z equals e to the z i over the sum over j of e to the z j'],
    ['\\mathrm{Attention}(Q,K,V)=\\mathrm{softmax}\\!\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V', 'Attention of Q, K and V, equals softmax of Q times K transpose over the square root of d k, times V'],
    ['\\theta \\leftarrow \\theta - \\text{lr} \\cdot \\nabla L(\\theta)', 'theta becomes theta minus lr times the gradient of L of theta'],
    ['h_t = \\tanh(W h_{t-1} + U x_t)', 'h t equals tanh of the quantity W times h sub t minus 1, plus U times x t'],
    ['x_t = (1 - t) \\cdot x_0 + t \\cdot \\varepsilon', 'x t equals the quantity 1 minus t, times x 0 plus t times epsilon'],
    ['\\mathrm{SE} = \\sqrt{\\frac{p(1-p)}{N}}', 'SE equals the square root of the quantity p times the quantity 1 minus p, over N'],
    ['P(\\text{A beats B}) = \\frac{1}{1 + 10^{(R_B - R_A)/400}}', 'P of A beats B equals 1 over the quantity 1 plus 10 to the power the quantity R B minus R A, over 400'],
    ['V(s) = \\max_a \\big[\\, r(s, a) + \\gamma \\, V(s\') \\,\\big]', 'V of s equals the max over a of the quantity r of s and a, plus gamma times V of s prime'],
    ['\\text{pass@}k = 1-(1-p)^k \\qquad \\text{pass}^k = p^k', 'pass at k equals 1 minus the quantity 1 minus p, to the k; and pass to the k equals p to the k'],
    ['\\text{attainable FLOP/s} = \\min(\\text{peak},\\ \\text{bandwidth} \\times \\text{intensity})', 'attainable FLOP per second equals the min of peak and bandwidth times intensity'],
    ['M=\\begin{pmatrix}1&0\\\\1&1\\end{pmatrix}', 'M equals the 2 by 2 matrix with rows: 1, 0; 1, 1'],
    ['L_{\\text{total}} = L + \\frac{\\lambda}{2} \\sum_i w_i^2', 'L total equals L plus lambda over 2 times the sum over i of w i squared'],
    ['E_{\\min} / S_{\\min}', 'E min over S min'],
  ])('reads %s', (tex, spoken) => {
    expect(latexToWords(tex)).toBe(spoken)
  })

  it('says "times the quantity" for p(1 - p) but "of" for a function call', () => {
    expect(latexToWords('p(1-p)')).toBe('p times the quantity 1 minus p')
    expect(latexToWords('L(w+h) - L(w)')).toBe('L of the quantity w plus h, minus L of w')
  })

  it('never leaves LaTeX syntax behind', () => {
    for (const tex of ['\\frac{\\partial \\ell}{\\partial z} = p - y', 'x \\in \\mathbb{R}^{C}', '\\left(\\frac{S}{S_{\\min}} - 1\\right)\\left(\\frac{E}{E_{\\min}} - 1\\right) = 1']) {
      expect(latexToWords(tex)).not.toMatch(/[\\{}^_$&]/u)
    }
  })

  it('uses a spoken override for the exact expression, ignoring whitespace, and records it', () => {
    const overrides = new Map([[latexOverrideKey('x \\in  \\mathbb{R}^{C}'), 'x in R to the C']])
    const used = new Set<string>()
    expect(latexToWords('x \\in \\mathbb{R}^{C}', overrides, used)).toBe('x in R to the C')
    expect(latexToWords('x_i', overrides, used)).toBe('x i')
    expect([...used]).toEqual(['x \\in \\mathbb{R}^{C}'])
  })
})
