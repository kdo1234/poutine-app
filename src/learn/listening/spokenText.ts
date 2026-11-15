/**
 * Markdown to spoken sentences for Learn listening mode (docs/learn/listening-mode-design.md).
 * Build time only (`learn:spoken:build`): strips markdown, reads inline code, LaTeX and the
 * Unicode math the pack types directly as words, and splits the result into sentences.
 *
 * - Fenced code blocks and hidden ```python check``` blocks are not read (code has no audio).
 * - A list item, table row, heading or worked-example line is its own sentence.
 * - `$…$` is math unless it is money: `$` straight after a digit run that isn't closed by
 *   another `$` ("$2 per million") is read "2 dollars".
 */
import { stripHiddenCheckBlocks } from '../domain/conceptReadSections.ts'
import { moneyAt } from '../../domain/inlineDollars.ts'
import { latexToWords, type SpokenMathOverrides } from './mathToWords.ts'
import { hashHeadingText, isTableRule, listItem, replaceAfterIdentifier, replaceLinkLabels } from '../../domain/lineScan.ts'
import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { stripTrailingCommaOrSemicolon, trimTrailingAny } from '../../domain/trailingTrim.ts'

export interface SpokenTextOptions {
  /** Per-equation spoken overrides (packs/ai/content/spoken.toml). */
  overrides?: SpokenMathOverrides
  /** Collects the override keys that applied. */
  usedOverrides?: Set<string>
}

// ───────────────────────── symbols ─────────────────────────

const GREEK_LETTERS: Record<string, string> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta', ι: 'iota', κ: 'kappa',
  λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', π: 'pi', ρ: 'rho', σ: 'sigma', τ: 'tau', φ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega',
  Δ: 'delta', Σ: 'sigma', Π: 'pi', Φ: 'phi', Ω: 'omega', Θ: 'theta', Λ: 'lambda', Γ: 'gamma',
}

const SUPERSCRIPTS: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+', ⁿ: 'n', ⁱ: 'i', ᵏ: 'k', ᵗ: 't' }
const SUBSCRIPTS: Record<string, string> = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', ᵢ: 'i', ⱼ: 'j', ₖ: 'k', ₜ: 't', ₙ: 'n', ₘ: 'm', ₓ: 'x' }

const SYMBOL_WORDS: Array<[RegExp, string]> = [
  [/≈/gu, ' is about '],
  [/×/gu, ' times '],
  [/÷/gu, ' divided by '],
  [/(?:→|->|⟶)/gu, ' to '],
  [/(?:←|<-)/gu, ' becomes '],
  [/≥/gu, ' is at least '],
  [/≤/gu, ' is at most '],
  [/≠/gu, ' is not '],
  [/±/gu, ' plus or minus '],
  [/∞/gu, ' infinity '],
  [/−/gu, ' minus '],
  [/∂/gu, ' partial '],
  [/[∑]/gu, ' sum '],
  [/∏/gu, ' product '],
  [/∇/gu, ' gradient '],
  [/⊙/gu, ' element-wise times '],
  [/▢/gu, 'blank'],
  [/↔/gu, ' and '],
  [/½/gu, ' one half '],
  [/¼/gu, ' one quarter '],
  [/¾/gu, ' three quarters '],
  [/(\d)\s*°C/gu, '$1 degrees Celsius'],
  [/(\d)\s*°F/gu, '$1 degrees Fahrenheit'],
  [/°/gu, ' degrees '],
  [/[µμ](?=s\b|m\b|g\b)/gu, ' micro'],
  [/ᵀ/gu, ' transpose '],
  [/∈/gu, ' in '],
]

/** "2⁻⁸" → "2 to the minus 8", "e²" → "e squared", "xᵢ" → "x i". */
function scriptsToWords(text: string): string {
  return text
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺ⁿⁱᵏᵗ]+/gu, (run) => {
      const plain = [...run].map((ch) => SUPERSCRIPTS[ch]).join('')
      if (plain === '2') return ' squared '
      if (plain === '3') return ' cubed '
      return ` to the ${plain.replace(/^-/u, 'minus ').replace(/^\+/u, 'plus ')} `
    })
    .replace(/[₀₁₂₃₄₅₆₇₈₉ᵢⱼₖₜₙₘₓ]+/gu, (run) => ` ${[...run].map((ch) => SUBSCRIPTS[ch]).join('')} `)
}

/** "√(2 / fan_in)" → "the square root of the quantity 2 over fan in,"; "√d_k" → "the square root of d_k". */
function rootsToWords(text: string): string {
  let out = ''
  let index = 0
  while (index < text.length) {
    const at = text.indexOf('√', index)
    if (at === -1) {
      out += text.slice(index)
      break
    }
    out += text.slice(index, at)
    if (text[at + 1] === '(') {
      let depth = 0
      let end = at + 1
      for (; end < text.length; end += 1) {
        if (text[end] === '(') depth += 1
        if (text[end] === ')') depth -= 1
        if (depth === 0) break
      }
      const inner = text.slice(at + 2, end)
      out += /^[\w.]+$/u.test(inner.trim()) ? ` the square root of ${inner}` : ` the square root of the quantity ${inner},`
      index = end + 1
    } else {
      out += ' the square root of '
      index = at + 1
    }
  }
  return out
}

/** The index of the `)` matching the `(` at `open`, or -1. */
function matchingParen(text: string, open: number): number {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1
    if (text[index] === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

const COMPOUND = /[+\-−×÷/=*·,≈]|\s(?:plus|minus|times|over)\s/u

/** The next `name(` or `name'(` at or after `from`, as `/([A-Za-z][A-Za-z0-9_]*)('*)\(/gu` finds it. */
function nextCall(text: string, from: number): { index: number; name: string; primes: number; end: number } | null {
  let at = from
  while (at < text.length) {
    if (!/[A-Za-z]/u.test(text[at] ?? '')) {
      at += 1
      continue
    }
    let nameEnd = at + 1
    while (nameEnd < text.length && /[A-Za-z0-9_]/u.test(text[nameEnd] ?? '')) nameEnd += 1
    let afterPrimes = nameEnd
    while (text[afterPrimes] === "'") afterPrimes += 1
    // A later start inside this word ends in the same place, so it cannot do better.
    if (text[afterPrimes] === '(') {
      return { index: at, name: text.slice(at, nameEnd), primes: afterPrimes - nameEnd, end: afterPrimes + 1 }
    }
    at = nameEnd
  }
  return null
}

/** Prose calls: "f(x)" → "f of x", "log(0.8 ÷ 0.5)" → "log of the quantity 0.8 ÷ 0.5,", "f'(u)" → "f prime of u". */
function callsToWords(text: string): string {
  let out = ''
  let index = 0
  let from = 0
  for (let match = nextCall(text, from); match; match = nextCall(text, from)) {
    const open = match.end - 1
    from = match.end
    const close = matchingParen(text, open)
    if (close === -1 || match.index < index) continue
    const inner = callsToWords(text.slice(open + 1, close))
    // "token(s)" is a plural, not a call.
    if (match.name.length > 1 && /^e?s$/u.test(inner)) continue
    const args = inner.split(/,\s*/u)
    const spokenArgs = args.length > 1 ? `${args.slice(0, -1).join(', ')} and ${args.at(-1)},` : COMPOUND.test(inner) ? `the quantity ${inner},` : inner
    out += `${text.slice(index, match.index)}${match.name}${' prime'.repeat(match.primes)} of ${spokenArgs}`
    index = close + 1
    from = close + 1
  }
  return out + text.slice(index)
}

/** "e^0.1" / "e^−Δ" / "e^{-x}" / "e^(−∞)" → "e to the 0.1" / "e to the minus Δ" / "e to the minus ∞". */
function caretsToWords(text: string): string {
  let out = text
  for (let at = out.indexOf('^('); at !== -1; at = out.indexOf('^(', at + 1)) {
    const close = matchingParen(out, at + 1)
    if (close === -1) break
    const inner = out.slice(at + 2, close)
    const spoken = /^\s*(?:[−-]\s*)?[\w.∞]+\s*$/u.test(inner) ? ` to the ${inner.trim().replace(/^[−-]\s*/u, 'minus ')}` : ` to the power ${inner},`
    out = out.slice(0, at) + spoken + out.slice(close + 1)
  }
  return out.replace(/\^(?:\s*\{)?\s*(?:([−-])\s*)?([\w.α-ωΑ-Ω∞]+)\}?/gu, (_match, sign: string | undefined, power: string) => {
    if (!sign && power === '2') return ' squared'
    if (!sign && power === '3') return ' cubed'
    return ` to the ${sign ? 'minus ' : ''}${power}`
  })
}

function greekToWords(text: string): string {
  return text.replace(/[α-ωΑ-Ω]/gu, (ch) => (GREEK_LETTERS[ch] ? ` ${GREEK_LETTERS[ch]} ` : ch))
}

/** "a · b" in a list reads as a pause; "2·3" and "σ · ε" as times. */
function middleDotsToWords(text: string): string {
  return text
    .replace(/(?<=[\w)\]²³])·(?=[\w(−-])/gu, ' times ')
    .replace(/(?<=(?:^|\s)[\p{L}\d]) · (?=[\p{L}\d](?:\s|$|[,.;:]))/gu, ' times ')
    .replace(/(?:(?<!\s)\s+)?·\s*/gu, ', ')
}

/** Math typed as Unicode in prose or code, as words. */
function symbolsToWords(text: string): string {
  let out = middleDotsToWords(rootsToWords(caretsToWords(text)))
  out = scriptsToWords(out)
  for (const [pattern, words] of SYMBOL_WORDS) out = out.replace(pattern, words)
  return greekToWords(out)
}

// ───────────────────────── inline code ─────────────────────────

const CODE_OPERATORS: Array<[RegExp, string]> = [
  [/\*\*\s*2\b/gu, ' squared '],
  [/\*\*/gu, ' to the power '],
  [/==/gu, ' is equal to '],
  [/!=/gu, ' is not equal to '],
  [/>=/gu, ' is at least '],
  [/<=/gu, ' is at most '],
  [/\+=/gu, ' plus equals '],
  [/-=/gu, ' minus equals '],
  [/\*=/gu, ' times equals '],
  [/\/=/gu, ' divided equals '],
  [/=>/gu, ' to '],
  [/\/\//gu, ' floor divided by '],
  [/(?<=\s|^)-(?=\S)/gu, ' minus '],
  [/=/gu, ' equals '],
  [/\+/gu, ' plus '],
  [/(?<=[\w)\]\s])-(?=[\s\w(])/gu, ' minus '],
  [/\*/gu, ' times '],
  [/\//gu, ' over '],
  [/%/gu, ' mod '],
  [/@/gu, ' matmul '],
  [/</gu, ' less than '],
  [/>/gu, ' greater than '],
  [/\|/gu, ' or '],
  [/&/gu, ' and '],
  [/~/gu, ' not '],
  [/!/gu, ' not '],
]

/** A string literal inside code: its words, with path and id punctuation spoken. */
function codeStringToWords(text: string): string {
  return text.replace(/\//gu, ' slash ').replace(/_/gu, ' ').replace(/\\n/gu, ' newline ').replace(/[{}[\]()"'\\]/gu, ' ')
}

/** Inline code as words: `torch.long` → "torch dot long", `F.softmax(x, dim=-1)` → "F dot softmax of x, dim equals minus 1". */
export function codeToWords(code: string): string {
  let text = code
    .replace(/\\(["'])/gu, '$1')
    .replace(/<\|([^|>]+)\|>/gu, ' $1 tag ')
    .replace(/<([A-Za-z]\w*)>/gu, ' $1 tag ')
    .replace(/\\n/gu, ' newline ')
  // String literals keep their words; everything outside them is code.
  const parts = text.split(/("[^"]*"|'[^']*')/u)
  text = parts
    .map((part, index) => {
      if (index % 2 === 1) return ` ${codeStringToWords(part.slice(1, -1))} `
      let piece = part
        .replace(/(?<=[A-Za-z_\])])\.(?=[A-Za-z_])/gu, ' dot ')
        .replace(/(?<![\w\])])\.(?=[A-Za-z_])/gu, '')
        .replace(/(?<=[\w\]])\(\s*\)/gu, '')
      piece = replaceAfterIdentifier(replaceAfterIdentifier(piece, '(', ' of '), '[', ' at ')
      // A hyphenated name ("sk-team-a", an API key) is one name: read the hyphens as pauses. Single
      // letters on both sides ("x-y") stay a subtraction.
      piece = piece.replace(/(?<![\w-])[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+(?![\w-])/gu, (name) =>
        name.split('-').some((part) => /[A-Za-z]{2,}/u.test(part)) ? name.replace(/-/gu, ' ') : name)
      piece = caretsToWords(piece)
      for (const [pattern, words] of CODE_OPERATORS) piece = piece.replace(pattern, words)
      return piece.replace(/[()[\]{}#`\\]/gu, ' ').replace(/_/gu, ' ')
    })
    .join('')
  return symbolsToWords(text).replace(/\s+/gu, ' ').trim()
}

// ───────────────────────── prose ─────────────────────────

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth']

function proseToWords(text: string): string {
  let out = replaceLinkLabels(text
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ''))
    .replace(/\*\*([^*]+?)\*\*/gu, '$1')
    .replace(/__([^_]+?)__/gu, '$1')
    .replace(/(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/gu, '$1')
    .replace(/(?<![\w])_(?=\S)([^_]+?)(?<=\S)_(?![\w])/gu, '$1')
    // Token notation before comparisons: "<0xC3>" is a byte token, "<eos>" a special token.
    .replace(/<0x([0-9A-Fa-f]{2})>/gu, 'the byte token hex $1')
    .replace(/<(?!(?:br|span|sup|sub|abbr|em|strong|b|i|u|mark|kbd)>)([a-z][a-z_]{1,15})>/gu, (_match, name: string) => `the ${name.replace(/_/gu, ' ')} token`)
    .replace(/(?<=[\p{L}\d)])\s*<\s*(?=[\d(−-])|(?<=\s)<(?=\s)/gu, ' is less than ')
    .replace(/(?<=[\p{L}\d)])\s*>\s*(?=[\d(−-])|(?<=\s)>(?=\s)/gu, ' is greater than ')
    .replace(/<\|([^|>]+)\|>/gu, ' $1 tag ')
    .replace(/<\/?(?:br|span|sup|sub|abbr|em|strong|b|i|u|mark|kbd)\b[^>]*>/giu, ' ')
    .replace(/<([^<>\n]+)>/gu, '$1')
    .replace(/(\d)\s*[–-]\s*(?=\d)/gu, '$1 to ')
    .replace(/(\d)\+(?![\d\w])/gu, '$1 or more')
    .replace(/(?<=\d)\(/gu, ' times (')
    .replace(/(\d)\s*%/gu, '$1 percent')
    .replace(/#(?=\d)/gu, 'number ')
    .replace(/~\s*(?=\d)/gu, 'about ')
    .replace(/(?<=[A-Za-z])\/s\b/gu, ' per second')
    .replace(/(?<=\d)\s+\/\s+|(?<=[)²³])\s+\/\s+(?=[\d(√])|(?<=[\d)\]²³]|\b[A-Za-z])\/(?=[\w(√−-])|(?<=\w)\/(?=[\d(√])/gu, ' over ')
    .replace(/(?<!\s)\s+\/\s+|\//gu, ' or ')
    .replace(/\+=/gu, ' plus equals ')
    .replace(/(?<![=!<>+\-*/])=(?!=)/gu, ' equals ')
    .replace(/\s\+\s|(?<=\w)\+(?=\w)/gu, ' plus ')
    .replace(/[{}]/gu, '')
    .replace(/\bC\+\+/gu, 'C plus plus')
    .replace(/(?<![\w])\+(?=[\w(])/gu, 'plus ')
    .replace(/(?<![\w])\+(?![\w])/gu, ' plus ')
    .replace(/&/gu, ' and ')
  out = symbolsToWords(callsToWords(out))
  return out.replace(/(?<=\w)_(?=\w)/gu, ' ').replace(/[*_~|\\#]/gu, ' ')
}

/** A money amount: "$2" → "2 dollars", "$1" → "1 dollar". */
function dollars(amount: string): string {
  return `${amount} ${amount === '1' ? 'dollar' : 'dollars'}`
}

/**
 * One line of inline markdown as words: code spans, `$…$` / `$$…$$` math and money, then the prose
 * between them.
 */
export function inlineToWords(text: string, options: SpokenTextOptions = {}): string {
  // A typed blank ("the cat sat on the ___") is the cloze blank ▢, which reads as "blank".
  text = text.replace(/_{3,}/gu, '▢')
  const pieces: string[] = []
  let prose = ''
  const flush = () => {
    // "`Document`s" reads as one word: a plural or possessive joins the code before it.
    const suffix = pieces.length ? /^(?:'s|s|es)\b/u.exec(prose)?.[0] : undefined
    if (suffix) {
      pieces[pieces.length - 1] += suffix
      prose = prose.slice(suffix.length)
    }
    if (prose) pieces.push(proseToWords(prose))
    prose = ''
  }
  let index = 0
  while (index < text.length) {
    const ch = text[index]
    if (ch === '\\' && text[index + 1] === '$') {
      const money = /^\d[\d,]*(?:\.\d+)?/u.exec(text.slice(index + 2))
      flush()
      pieces.push(money ? dollars(money[0]) : 'dollar')
      index += 2 + (money?.[0].length ?? 0)
      continue
    }
    if (ch === '`') {
      const fence = /^`+/u.exec(text.slice(index))?.[0] ?? '`'
      const end = text.indexOf(fence, index + fence.length)
      if (end !== -1) {
        flush()
        pieces.push(codeToWords(text.slice(index + fence.length, end).trim()))
        index = end + fence.length
        continue
      }
    }
    if (ch === '$') {
      if (text.startsWith('$$', index)) {
        const end = text.indexOf('$$', index + 2)
        if (end !== -1) {
          flush()
          pieces.push(latexToWords(text.slice(index + 2, end), options.overrides, options.usedOverrides))
          index = end + 2
          continue
        }
      }
      const money = moneyAt(text, index)
      if (money) {
        flush()
        pieces.push(dollars(money.amount))
        index += money.length
        continue
      }
      const end = text.indexOf('$', index + 1)
      if (end !== -1) {
        flush()
        pieces.push(latexToWords(text.slice(index + 1, end), options.overrides, options.usedOverrides))
        index = end + 1
        continue
      }
    }
    prose += ch
    index += 1
  }
  flush()
  return tidySpacing(pieces.join(' '))
}

function tidySpacing(text: string): string {
  const tidied = text
    .replace(/\s+/gu, ' ')
    // An author's gloss of a symbol that now reads as the same words: "minus infinity (minus infinity)".
    .replace(/(?<![\p{L}])(\p{L}[\p{L} ]{0,40}?) \(\1\)/giu, '$1')
    .replace(/(?<!\s)\s+([,.;:!?)\]”’])/gu, '$1')
    .replace(/([([“‘])\s+/gu, '$1')
    .replace(/,(?:\s*,)+/gu, ',')
    .replace(/,\s*([.;:!?])/gu, '$1')
    .replace(/\(\s*\)/gu, '')
  return stripTrailingCommaOrSemicolon(tidied).trim()
}

// ───────────────────────── sentences ─────────────────────────

const ABBREVIATIONS = /(?:\b(?:e\.g|i\.e|vs|etc|approx|cf|Dr|Mr|Mrs|Ms|St|No|Fig|Eq|al|U\.S|a\.k\.a)|\b[A-Z])\.$/u

/** Splits text into sentences at . ! ? (and …) followed by a space and a capital, digit or quote. */
export function splitSentences(text: string): string[] {
  const sentences: string[] = []
  const boundary = /(?<![.!?…])([.!?…]+["”’)\]]*)\s+(?=["“‘(]?[\p{Lu}\d])/gu
  let start = 0
  for (let match = boundary.exec(text); match; match = boundary.exec(text)) {
    const end = match.index + (match[1]?.length ?? 0)
    const candidate = text.slice(start, end)
    if (ABBREVIATIONS.test(trimTrailingAny(candidate, '"”’)]'))) continue
    sentences.push(candidate.trim())
    start = end
  }
  sentences.push(text.slice(start).trim())
  return sentences.filter((sentence) => /[\p{L}\p{N}]/u.test(sentence)).map(finishSentence)
}

/** Every sentence ends in punctuation, so the voice closes it. */
function finishSentence(sentence: string): string {
  const trimmed = stripTrailingCommaOrSemicolon(sentence).trim()
  return /[.!?…:]["”’)\]]*$/u.test(trimmed) ? trimmed : `${trimmed}.`
}

// ───────────────────────── blocks ─────────────────────────

const TABLE_ROW = /^\s*\|(.*)\|\s*$/u

function tableCells(line: string): string[] {
  return (TABLE_ROW.exec(line)?.[1] ?? line).split('|').map((cell) => cell.trim())
}

/** Display-math blocks on one line: each newline run inside a $$ pair becomes a space. */
function joinDisplayMathLines(text: string): string {
  let out = ''
  let copied = 0
  for (let open = text.indexOf('$$'); open >= 0; open = text.indexOf('$$', copied)) {
    const close = text.indexOf('$$', open + 2)
    if (close < 0) break
    out += text.slice(copied, open) + '$$' + text.slice(open + 2, close).replace(/(?:(?<!\s)\s+)?\n\s*/gu, ' ') + '$$'
    copied = close + 2
  }
  return out + text.slice(copied)
}

/**
 * The lines a markdown block reads as, one per spoken unit of text: paragraphs joined, each list
 * item, heading and table row separate. Fenced code and hidden check blocks are dropped.
 */
export function markdownBlocks(markdown: string): string[] {
  const text = joinDisplayMathLines(stripHiddenCheckBlocks(markdown)
    .replace(/```[\s\S]*?(?:```|$)/gu, '\n\n'))
  const blocks: string[] = []
  let paragraph: string[] = []
  let header: string[] | null = null
  const flush = () => {
    if (paragraph.length) blocks.push(paragraph.join(' '))
    paragraph = []
  }
  for (const rawLine of markdownTextLines(text)) {
    const line = rawLine.replace(/^\s*>\s?/u, '')
    if (!line.trim()) {
      flush()
      header = null
      continue
    }
    if (TABLE_ROW.test(line)) {
      flush()
      if (isTableRule(line)) continue
      const cells = tableCells(line)
      if (!header) {
        header = cells
        continue
      }
      const columns = header
      blocks.push(cells.map((cell, index) => (columns[index] ? `${columns[index]}: ${cell}` : cell)).filter((cell) => !/^[^:]*:\s*[—–-]?$/u.test(cell)).join('; '))
      continue
    }
    header = null
    // Display math on its own line is a sentence of its own.
    if (/^\s*\$\$.*\$\$\s*$/u.test(line)) {
      flush()
      blocks.push(line.trim())
      continue
    }
    const heading = hashHeadingText(line)
    if (heading !== null) {
      flush()
      blocks.push(heading)
      continue
    }
    const item = listItem(line)
    if (item) {
      flush()
      if (item.ordinal !== undefined) {
        const ordinal = Number(item.ordinal)
        const word = ORDINALS[ordinal - 1]
        blocks.push(word ? `${word}, ${item.text}` : `Number ${ordinal}: ${item.text}`)
      } else blocks.push(item.text)
      continue
    }
    paragraph.push(line.trim())
  }
  flush()
  return blocks
}

/** Markdown as spoken sentences: math in words, no markdown, never an empty sentence. */
export function markdownToSentences(markdown: string, options: SpokenTextOptions = {}): string[] {
  // A worked-example line that continues an equation ("   = 0.8 × 0.470 …") reads "That equals …".
  return markdownBlocks(markdown).flatMap((block) => splitSentences(inlineToWords(block.replace(/^\s*=\s*/u, 'That equals '), options)))
}
