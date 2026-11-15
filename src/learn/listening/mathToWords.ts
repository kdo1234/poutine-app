/**
 * LaTeX to spoken English for Learn listening mode (docs/learn/listening-mode-design.md, V2).
 * Build time only: `learn:spoken:build` runs it and commits the words, so the app never converts
 * math. A small hand-written converter for the subset the Learn pack uses; it was chosen over
 * speech-rule-engine (ClearSpeak) because it reads named functions, subscripts and grouping more
 * clearly by ear (see the design doc for the comparison).
 *
 * Grouping is spoken, never left to pitch: a compound group reads "the quantity …," and a
 * compound exponent "to the power …,"; the trailing comma is the pause that closes it.
 */

const GREEK: Record<string, string> = {
  alpha: 'alpha', beta: 'beta', gamma: 'gamma', delta: 'delta', epsilon: 'epsilon', varepsilon: 'epsilon',
  zeta: 'zeta', eta: 'eta', theta: 'theta', vartheta: 'theta', iota: 'iota', kappa: 'kappa', lambda: 'lambda',
  mu: 'mu', nu: 'nu', xi: 'xi', pi: 'pi', rho: 'rho', sigma: 'sigma', tau: 'tau', upsilon: 'upsilon',
  phi: 'phi', varphi: 'phi', chi: 'chi', psi: 'psi', omega: 'omega',
  Gamma: 'capital gamma', Delta: 'capital delta', Theta: 'capital theta', Lambda: 'capital lambda',
  Pi: 'capital pi', Sigma: 'capital sigma', Phi: 'capital phi', Psi: 'capital psi', Omega: 'capital omega',
  ell: 'ell', infty: 'infinity', partial: 'partial', hbar: 'h bar',
}

/** Commands spoken as an operator between operands. */
const OPERATORS: Record<string, string> = {
  cdot: 'times', times: 'times', div: 'divided by', pm: 'plus or minus', mp: 'minus or plus',
  approx: 'is about', sim: 'is distributed as', propto: 'is proportional to', equiv: 'is equivalent to',
  le: 'is at most', leq: 'is at most', ge: 'is at least', geq: 'is at least', ne: 'is not equal to', neq: 'is not equal to',
  ll: 'is much less than', gg: 'is much greater than', mid: 'given',
  in: 'in', notin: 'not in', subset: 'is a subset of', subseteq: 'is a subset of',
  leftarrow: 'becomes', gets: 'becomes', rightarrow: 'goes to', to: 'goes to', mapsto: 'maps to',
  Rightarrow: 'implies', implies: 'implies', iff: 'if and only if', odot: 'element-wise times', otimes: 'tensor', circ: 'composed with',
}

const CHAR_OPERATORS: Record<string, string> = {
  '+': 'plus', '-': 'minus', '−': 'minus', '=': 'equals', '<': 'is less than', '>': 'is greater than',
  '/': 'over', '×': 'times', '·': 'times', '≈': 'is about', '≤': 'is at most', '≥': 'is at least', '≠': 'is not equal to',
  '±': 'plus or minus', '→': 'goes to', '←': 'becomes', '|': 'given', ':': 'such that', '!': 'factorial',
}

/** Named functions: always read "<name> of <argument>". */
const FUNCTIONS = new Set(['log', 'ln', 'exp', 'sin', 'cos', 'tan', 'tanh', 'sigmoid', 'softmax', 'relu', 'det', 'arg', 'Pr', 'max', 'min', 'argmax', 'argmin', 'sup', 'inf', 'lim'])
const FUNCTION_WORDS: Record<string, string> = { max: 'the max', min: 'the min', argmax: 'the arg max', argmin: 'the arg min', sup: 'the supremum', inf: 'the infimum', lim: 'the limit', Pr: 'the probability', det: 'the determinant', exp: 'exp' }

/** Big operators: read "the sum over …" / "the sum for i from a to b", then "of" the body. */
const BIG_OPERATORS: Record<string, string> = { sum: 'the sum', prod: 'the product', int: 'the integral', bigcup: 'the union', bigcap: 'the intersection' }

/** Font and text wrappers whose argument is read as-is. */
const TEXT_COMMANDS = new Set(['text', 'textrm', 'textit', 'textbf', 'texttt', 'mathrm', 'operatorname', 'mathit', 'mathbf', 'mathsf', 'mathtt', 'boldsymbol', 'bm'])
const SPACING = new Set([',', ';', '!', ' ', ':', '>', 'quad', 'qquad', 'enspace', 'thinspace', 'medspace', 'thickspace', 'negthinspace'])
const SIZING = new Set(['left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'middle'])
const DOUBLE_STRUCK: Record<string, string> = { R: 'the reals', N: 'the naturals', Z: 'the integers', Q: 'the rationals', C: 'the complex numbers', E: 'the expected value' }
const ACCENTS: Record<string, string> = { hat: 'hat', bar: 'bar', tilde: 'tilde', vec: 'vector', dot: 'dot', overline: 'bar' }

/** The inside of \text{…}: words as written, with the few symbols the pack uses spoken. */
function textToWords(raw: string): string {
  return raw
    .replace(/\/s\b/gu, ' per second')
    .replace(/@/gu, ' at ')
    .replace(/[_/]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

// ───────────────────────── tokens ─────────────────────────

/** `space`: the token follows whitespace (kept for \text{…} arguments, ignored in math). */
type Token = { t: 'cmd' | 'num' | 'char'; v: string; space?: boolean }

function tokenize(tex: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  let space = false
  const push = (t: Token['t'], v: string) => {
    tokens.push(space ? { t, v, space } : { t, v })
    space = false
  }
  while (i < tex.length) {
    const ch = tex[i] ?? ''
    if (ch === '\\') {
      const letters = /^[A-Za-z]+/u.exec(tex.slice(i + 1))
      if (letters) {
        push('cmd', letters[0])
        i += 1 + letters[0].length
      } else {
        push('cmd', tex[i + 1] ?? '')
        i += 2
      }
      continue
    }
    if (/\s/u.test(ch)) {
      space = true
      i += 1
      continue
    }
    const number = /^\d+(?:,\d{3})*(?:\.\d+)?/u.exec(tex.slice(i))
    if (number) {
      push('num', number[0])
      i += number[0].length
      continue
    }
    const codePoint = String.fromCodePoint(tex.codePointAt(i) ?? 0)
    push('char', codePoint)
    i += codePoint.length
  }
  return tokens
}

// ───────────────────────── tree ─────────────────────────

interface Scripts {
  sub?: MathNode[]
  sup?: MathNode[]
  primes?: number
}

type MathNode = Scripts &
  (
    | { k: 'num'; v: string }
    | { k: 'ident'; v: string }
    | { k: 'words'; v: string }
    | { k: 'func'; v: string }
    | { k: 'op'; v: string }
    | { k: 'sep'; v: string }
    | { k: 'bigop'; v: string }
    | { k: 'frac'; num: MathNode[]; den: MathNode[] }
    | { k: 'sqrt'; body: MathNode[]; index?: MathNode[] }
    | { k: 'group'; body: MathNode[] }
    | { k: 'fenced'; open: string; body: MathNode[] }
    | { k: 'accent'; v: string; body: MathNode[] }
    | { k: 'matrix'; rows: MathNode[][][] }
  )

const OPENERS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '|': '|', langle: 'rangle', lfloor: 'rfloor', lceil: 'rceil', lVert: 'rVert', Vert: 'Vert' }

class Parser {
  private pos = 0
  private readonly tokens: Token[]
  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  parseAll(): MathNode[] {
    return this.parseRow(() => false)
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos]
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++]
  }

  /** Reads nodes until `stop` says so (the stopping token is left unread). */
  private parseRow(stop: (token: Token) => boolean): MathNode[] {
    const nodes: MathNode[] = []
    for (let token = this.peek(); token && !stop(token); token = this.peek()) {
      if (token.t === 'char' && (token.v === '^' || token.v === '_')) {
        this.next()
        const target = nodes.at(-1) ?? { k: 'words', v: '' }
        if (!nodes.length) nodes.push(target)
        const script = this.parseArgument()
        if (token.v === '^') {
          const [onlyScript] = script
          const primeOnly = script.length === 1 && onlyScript?.k === 'ident' && onlyScript.v === 'prime'
          if (primeOnly) target.primes = (target.primes ?? 0) + 1
          else target.sup = script
        } else target.sub = script
        continue
      }
      if (token.t === 'char' && token.v === "'") {
        this.next()
        const target = nodes.at(-1)
        if (target) target.primes = (target.primes ?? 0) + 1
        continue
      }
      const node = this.parseAtom()
      if (!node) continue
      const previous = nodes.at(-1)
      // \partial L reads as one name ("partial L"), so a fraction of partials stays simple.
      if (previous?.k === 'ident' && previous.v === 'partial' && !previous.sub && !previous.sup && node.k === 'ident') {
        previous.v = `partial ${node.v}`
        continue
      }
      nodes.push(node)
    }
    return nodes
  }

  /** A script or command argument: a braced group, or one token. */
  private parseArgument(): MathNode[] {
    const token = this.peek()
    if (!token) return []
    if (token.t === 'char' && token.v === '{') {
      this.next()
      const body = this.parseRow((t) => t.t === 'char' && t.v === '}')
      this.next()
      return body
    }
    if (token.t === 'num' && token.v.length > 1) {
      // `x^23` in TeX is x^2 followed by 3.
      this.tokens.splice(this.pos, 1, { t: 'num', v: token.v[0] ?? '' }, { t: 'num', v: token.v.slice(1) })
    }
    const atom = this.parseAtom()
    return atom ? [atom] : []
  }

  /** The raw text of a braced argument (for \text{…}), without parsing it as math. */
  private rawArgument(): string {
    const token = this.peek()
    if (!token || token.t !== 'char' || token.v !== '{') return ''
    this.next()
    let depth = 1
    let text = ''
    for (let t = this.next(); t; t = this.next()) {
      if (t.t === 'char' && t.v === '{') depth += 1
      if (t.t === 'char' && t.v === '}') {
        depth -= 1
        if (depth === 0) break
      }
      if (t.space) text += ' '
      text += t.t === 'cmd' ? (t.v.length === 1 ? t.v : ` \\${t.v} `) : t.v
    }
    return text
  }

  private parseFenced(open: string): MathNode {
    const close = OPENERS[open]
    const body = this.parseRow((t) => {
      if (t.t === 'cmd' && (t.v === 'right' || t.v === close)) return true
      return t.t === 'char' && t.v === close
    })
    const token = this.next()
    // \right) closes with two tokens.
    if (token?.t === 'cmd' && token.v === 'right') this.next()
    return { k: 'fenced', open, body }
  }

  private parseAtom(): MathNode | null {
    const token = this.next()
    if (!token) return null
    if (token.t === 'num') return { k: 'num', v: token.v }
    if (token.t === 'char') {
      const ch = token.v
      if (ch === '{') {
        const body = this.parseRow((t) => t.t === 'char' && t.v === '}')
        this.next()
        return { k: 'group', body }
      }
      if (ch === '(' || ch === '[') return this.parseFenced(ch)
      if (ch === ',' || ch === ';') return { k: 'sep', v: ch }
      if (ch === '&') return { k: 'sep', v: '&' }
      if (ch === '@') return { k: 'words', v: 'at' }
      if (CHAR_OPERATORS[ch]) return { k: 'op', v: CHAR_OPERATORS[ch] }
      if (ch === ')' || ch === ']' || ch === '}') return null
      if (ch === '.') return { k: 'words', v: 'dot' }
      return { k: 'ident', v: ch }
    }
    const name = token.v
    if (SIZING.has(name)) {
      const delimiter = this.next()
      if (!delimiter) return null
      const open = delimiter.v
      if (name === 'right' || name.endsWith('r')) return null
      if (open === '.') return null
      if (OPENERS[open]) return this.parseFenced(open)
      return null
    }
    if (SPACING.has(name)) return name === 'qquad' || name === 'quad' ? { k: 'sep', v: '; and' } : null
    if (name === '\\') return { k: 'sep', v: ';' }
    if (name === '{' || name === '}') return null
    if (name === '%') return { k: 'words', v: 'percent' }
    if (name === '$') return { k: 'words', v: 'dollars' }
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') return { k: 'frac', num: this.parseArgument(), den: this.parseArgument() }
    if (name === 'sqrt') {
      let index: MathNode[] | undefined
      const peek = this.peek()
      if (peek?.t === 'char' && peek.v === '[') {
        this.next()
        index = this.parseRow((t) => t.t === 'char' && t.v === ']')
        this.next()
      }
      return { k: 'sqrt', body: this.parseArgument(), index }
    }
    if (TEXT_COMMANDS.has(name)) {
      const raw = this.rawArgument().trim()
      if (FUNCTIONS.has(raw)) return { k: 'func', v: raw }
      if (/^[A-Za-z]$/u.test(raw) || GREEK[raw.replace(/^\\/u, '')]) return { k: 'ident', v: GREEK[raw.replace(/^\\/u, '')] ?? raw }
      return { k: 'words', v: textToWords(raw) }
    }
    if (name === 'mathbb') {
      const raw = this.rawArgument().trim()
      return { k: 'ident', v: DOUBLE_STRUCK[raw] ?? raw }
    }
    if (name === 'mathcal') return { k: 'ident', v: `script ${this.rawArgument().trim()}` }
    if (ACCENTS[name]) return { k: 'accent', v: ACCENTS[name], body: this.parseArgument() }
    if (name === 'begin') {
      this.rawArgument()
      const rows: MathNode[][][] = [[]]
      const pushCell = (finished: MathNode[]) => {
        const current = rows.at(-1)
        if (current) current.push(finished)
      }
      let cell: MathNode[] = []
      for (let t = this.peek(); t; t = this.peek()) {
        if (t.t === 'cmd' && t.v === 'end') {
          this.next()
          this.rawArgument()
          break
        }
        const nodes = this.parseRow((x) => (x.t === 'char' && x.v === '&') || (x.t === 'cmd' && (x.v === '\\' || x.v === 'end')))
        cell = cell.concat(nodes)
        const separator = this.peek()
        if (separator?.t === 'char' && separator.v === '&') {
          this.next()
          pushCell(cell)
          cell = []
        } else if (separator?.t === 'cmd' && separator.v === '\\') {
          this.next()
          pushCell(cell)
          cell = []
          rows.push([])
        }
      }
      if (cell.length) pushCell(cell)
      return { k: 'matrix', rows: rows.filter((row) => row.length > 0) }
    }
    if (name === 'top' || name === 'intercal' || name === 'prime') return { k: 'ident', v: name === 'prime' ? 'prime' : 'transpose' }
    if (name === 'nabla') return { k: 'op', v: 'nabla' }
    if (BIG_OPERATORS[name]) return { k: 'bigop', v: name }
    if (FUNCTIONS.has(name)) return { k: 'func', v: name }
    if (OPERATORS[name]) return { k: 'op', v: OPERATORS[name] }
    if (GREEK[name]) return { k: 'ident', v: GREEK[name] }
    if (name === 'ldots' || name === 'cdots' || name === 'dots') return { k: 'words', v: 'and so on' }
    if (OPENERS[name]) return this.parseFenced(name)
    return { k: 'words', v: name }
  }
}

// ───────────────────────── speech ─────────────────────────

/** Functions that take a range under them: \max_a reads "the max over a of". */
const RANGE_FUNCTIONS = new Set(['max', 'min', 'argmax', 'argmin', 'sup', 'inf', 'lim'])

function isOp(node: MathNode | undefined): boolean {
  return !node || node.k === 'op' || node.k === 'sep' || node.k === 'bigop'
}

/** True when a row has a top-level operator or separator that needs spoken grouping. */
function hasTopLevelOperator(nodes: readonly MathNode[]): boolean {
  return nodes.some((node, index) => (node.k === 'op' && node.v !== 'nabla' && !(index === 0 && node.v === 'minus')) || node.k === 'sep' || node.k === 'bigop')
}

/** One atom, optionally negated: x, -0.42, z_i, \theta. */
function isAtomic(nodes: readonly MathNode[]): boolean {
  const body = nodes[0]?.k === 'op' && nodes[0].v === 'minus' ? nodes.slice(1) : nodes
  if (body.length !== 1) return false
  const [node] = body
  if (!node) return false
  if (node.k === 'group') return isAtomic(node.body)
  return node.k === 'num' || node.k === 'ident' || node.k === 'words' || node.k === 'func'
}

/** A script is read plainly: a function name is its name ("S min"), not "the min". */
function speakScript(nodes: readonly MathNode[]): string {
  const [only] = nodes
  if (nodes.length === 1 && only?.k === 'func') return only.v
  return speakRow(nodes)
}

function withScripts(base: string, node: MathNode): string {
  let text = base
  if (node.primes) text += ' prime'.repeat(node.primes)
  if (node.sub && node.sub.length) {
    text += isAtomic(node.sub) && node.sub[0]?.k !== 'op' ? ` ${speakScript(node.sub)}` : ` sub ${speakRow(node.sub)},`
  }
  if (node.sup && node.sup.length) text += ` ${speakSuperscript(node.sup)}`
  return text
}

function speakSuperscript(sup: readonly MathNode[]): string {
  const [only] = sup
  if (sup.length === 1 && only?.k === 'num' && only.v === '2') return 'squared'
  if (sup.length === 1 && only?.k === 'num' && only.v === '3') return 'cubed'
  if (sup.length === 1 && only?.k === 'ident' && (only.v === 'transpose' || only.v === 'T')) return 'transpose'
  if (sup.length === 1 && only?.k === 'ident' && only.v === 'prime') return 'prime'
  if (sup.length === 1 && only?.k === 'op' && only.v === 'times') return 'star'
  if (isAtomic(sup)) return `to the ${speakScript(sup)}`
  return `to the power ${speakRow(sup)},`
}

function speakFraction(node: Extract<MathNode, { k: 'frac' }>): string {
  const numerator = hasTopLevelOperator(node.num) ? `the quantity ${speakRow(node.num)},` : speakRow(node.num)
  let denominator: string
  if (isAtomic(node.den) || (node.den.length === 1 && node.den[0]?.k === 'sqrt')) denominator = speakRow(node.den)
  else if (node.den[0]?.k === 'bigop') denominator = `${speakRow(node.den)},`
  else denominator = `the quantity ${speakRow(node.den)},`
  return `${numerator} over ${denominator}`
}

function speakSqrt(node: Extract<MathNode, { k: 'sqrt' }>): string {
  const root = node.index ? `the ${speakRow(node.index)}th root of` : 'the square root of'
  return isAtomic(node.body) ? `${root} ${speakRow(node.body)}` : `${root} the quantity ${speakRow(node.body)},`
}

/** Arguments of a function call: "a", "a and b", "a, b and c". A single compound argument is "the quantity …,". */
function speakArguments(body: readonly MathNode[]): string {
  const args: MathNode[][] = [[]]
  for (const node of body) {
    if (node.k === 'sep' && node.v === ',') args.push([])
    else args.at(-1)?.push(node)
  }
  const present = args.filter((arg) => arg.length)
  const [arg] = present
  if (present.length === 1 && arg) {
    if (hasTopLevelOperator(arg)) return `the quantity ${speakRow(arg)},`
    return isAtomic(arg) ? speakRow(arg) : `${speakRow(arg)},`
  }
  const spoken = present.map((arg) => speakRow(arg))
  return `${spoken.slice(0, -1).join(', ')} and ${spoken.at(-1)},`
}

function speakFenced(node: Extract<MathNode, { k: 'fenced' }>): string {
  if (node.open === '|') return withScripts(`the absolute value of ${speakRow(node.body)},`, node)
  if (node.open === 'lVert' || node.open === 'Vert') return withScripts(`the norm of ${speakRow(node.body)},`, node)
  if (node.open === 'lfloor') return withScripts(`the floor of ${speakRow(node.body)},`, node)
  if (node.open === 'lceil') return withScripts(`the ceiling of ${speakRow(node.body)},`, node)
  const inner = hasTopLevelOperator(node.body) ? `the quantity ${speakRow(node.body)},` : speakRow(node.body)
  return withScripts(inner, node)
}

function speakMatrix(node: Extract<MathNode, { k: 'matrix' }>): string {
  const columns = Math.max(...node.rows.map((row) => row.length))
  const rows = node.rows.map((row) => row.map((cell) => speakRow(cell)).join(', '))
  return `the ${node.rows.length} by ${columns} matrix with rows: ${rows.join('; ')};`
}

function speakNode(node: MathNode): string {
  switch (node.k) {
    case 'num':
    case 'ident':
    case 'words':
      return withScripts(node.v, node)
    case 'func':
      return withScripts(FUNCTION_WORDS[node.v] ?? node.v, node)
    case 'op':
      return node.v === 'nabla' ? 'the gradient of' : node.v
    case 'sep':
      return node.v === '&' ? ',' : node.v
    case 'bigop':
      return speakBigOperator(node)
    case 'frac':
      return withScripts(speakFraction(node), node)
    case 'sqrt':
      return withScripts(speakSqrt(node), node)
    case 'group':
      return withScripts(speakRow(node.body), node)
    case 'fenced':
      return speakFenced(node)
    case 'accent':
      return withScripts(`${speakRow(node.body)} ${node.v}`, node)
    case 'matrix':
      return speakMatrix(node)
  }
}

/** Is `node` a name that the following bracketed group is the argument of? */
function takesArgument(node: MathNode, next: MathNode | undefined): next is Extract<MathNode, { k: 'fenced' }> {
  if (!next || next.k !== 'fenced' || (next.open !== '(' && next.open !== '[')) return false
  if (node.k === 'func') return true
  if (next.open !== '(') return false
  if (node.k === 'words' && /^[A-Za-z]/u.test(node.v)) return true
  if (node.k !== 'ident' || node.sup) return false
  // p(1 - p) multiplies; f(x), L(w + h), V(s') apply.
  const first = next.body[0]
  return !(first && first.k === 'num')
}

function speakBigOperator(node: Extract<MathNode, { k: 'bigop' }>): string {
  const name = BIG_OPERATORS[node.v]
  if (!node.sub && !node.sup) return `${name} of`
  const sub = node.sub ?? []
  const assignment = sub.findIndex((part) => part.k === 'op' && part.v === 'equals')
  if (assignment > 0 && node.sup) return `${name}, for ${speakRow(sub.slice(0, assignment))} from ${speakRow(sub.slice(assignment + 1))} to ${speakRow(node.sup)}, of`
  if (node.sup) return `${name} from ${speakRow(sub)} to ${speakRow(node.sup)} of`
  return `${name} over ${speakRow(sub)} of`
}

/** "the max over a of", "log of", "softmax of". */
function speakFunctionName(node: Extract<MathNode, { k: 'func' }>): string {
  const word = FUNCTION_WORDS[node.v] ?? node.v
  if (node.sub && RANGE_FUNCTIONS.has(node.v)) return `${word} over ${speakRow(node.sub)} of`
  return `${withScripts(word, node)} of`
}

function isFactor(node: MathNode | undefined): boolean {
  return Boolean(node) && !isOp(node) && node?.k !== 'words'
}

/** Implicit multiplication is spoken as "times" unless both sides are bare letters or numbers ("T gamma"). */
function needsTimes(left: MathNode, right: MathNode, rightApplies: boolean): boolean {
  if (!isFactor(left)) return false
  if (right.k === 'bigop' || right.k === 'func' || rightApplies) return true
  if (!isFactor(right)) return false
  const plain = (node: MathNode) => (node.k === 'ident' || node.k === 'num') && !node.sub && !node.sup && !node.primes
  return !(plain(left) && plain(right))
}

function speakRow(nodes: readonly MathNode[]): string {
  const parts: string[] = []
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]
    if (!node) continue
    const next = nodes[index + 1]
    let last: MathNode = node
    if (takesArgument(node, next)) {
      const name = node.k === 'func' ? speakFunctionName(node) : `${speakNode(node)} of`
      const call = `${name} ${speakArguments(next.body)}`
      const spoken = next.sub ? `entry ${speakScript(next.sub)} of ${call}` : call
      parts.push(next.sup ? `${spoken.replace(/,$/u, '')}, ${speakSuperscript(next.sup)}` : spoken)
      index += 1
      last = next
    } else if (node.k === 'func' && next && !isOp(next)) {
      parts.push(speakFunctionName(node))
      continue
    } else {
      parts.push(speakNode(node))
    }
    const after = nodes[index + 1]
    if (after && needsTimes(last, after, takesArgument(after, nodes[index + 2]))) parts.push('times')
  }
  return tidy(parts.join(' '))
}

/** Collapses spaces and runs of pauses; a run containing ";" stays a ";". */
function tidy(text: string): string {
  return text
    .replace(/\s+/gu, ' ')
    .replace(/(?<!\s)\s+([,;])/gu, '$1')
    .replace(/[,;](?:\s*[,;])+/gu, (run) => (run.includes(';') ? ';' : ','))
    .trim()
}

/** Normalises a LaTeX expression for override lookup: whitespace collapsed. */
export function latexOverrideKey(tex: string): string {
  return tex.replace(/\s+/gu, ' ').trim()
}

/** Spoken overrides keyed by `latexOverrideKey(tex)` (packs/ai/content/spoken.toml). */
export type SpokenMathOverrides = ReadonlyMap<string, string>

/**
 * A LaTeX expression as unambiguous spoken English. An override for the exact expression wins;
 * `used` collects the override keys that applied.
 */
export function latexToWords(tex: string, overrides?: SpokenMathOverrides, used?: Set<string>): string {
  const key = latexOverrideKey(tex)
  const override = overrides?.get(key)
  if (override !== undefined) {
    used?.add(key)
    return override
  }
  // A blank to fill (▢, \\square or a typed ___) is the word "blank".
  const withBlanks = tex.replace(/▢|\\square\b|_{3,}/gu, ' \\text{blank} ')
  return tidy(speakRow(new Parser(tokenize(withBlanks)).parseAll())).replace(/^[,;]\s*|[,;]$/gu, '')
}
