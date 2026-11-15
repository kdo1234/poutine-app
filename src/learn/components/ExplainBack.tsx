import { useInsertionEffect, useId, useRef, useState, type ReactNode } from 'react'
import { TextButton } from '../../components/TextButton'
import { TextareaInput } from '../../components/TextareaInput'
import type { ReviewGrade } from '../../domain/spacedRepetition'
import { explainGrade, explainPrompt, parseExplainVerdict, type ExplainPage, type ExplainVerdict } from '../domain/explainBack.ts'

export interface ExplainBackProps {
  slug: string
  page: ExplainPage
  /** Sends one prompt to the configured chat model and resolves its reply; omitted or failing → self-grade. */
  askModel?: (prompt: string) => Promise<string>
  /** Saves the explanation on the page's explain card and applies the grade; resolves true once saved. */
  onSave?: (explanation: string, grade: ReviewGrade) => Promise<boolean>
}

type Phase =
  | { kind: 'writing' }
  | { kind: 'checking' }
  | { kind: 'graded'; verdict: ExplainVerdict }
  | { kind: 'self'; reason: string }
  | { kind: 'saved'; grade: ReviewGrade; verdict?: ExplainVerdict }

const SELF_GRADES: { label: string; grade: ReviewGrade }[] = [
  { label: 'Got it', grade: 'easy' },
  { label: 'Partly', grade: 'good' },
  { label: 'Missed', grade: 'again' },
]

/**
 * "Explain it back" (PLAN.md §16.1 item 3): write two sentences in your own words. The configured
 * chat model checks them against the page's key points and corrects anything wrong; without a
 * model you compare against the key points yourself. Either way the explanation is saved on the
 * page's `explain` card, which comes back in review.
 */
export function ExplainBack({ slug, page, askModel, onSave }: ExplainBackProps): ReactNode {
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'writing' })
  const [saveError, setSaveError] = useState(false)
  const inputId = useId()
  const slugRef = useRef(slug)
  useInsertionEffect(() => { slugRef.current = slug })

  const [seenSlug, setSeenSlug] = useState(slug)
  if (seenSlug !== slug) {
    setSeenSlug(slug)
    setText('')
    setPhase({ kind: 'writing' })
  }

  async function save(grade: ReviewGrade, verdict?: ExplainVerdict, forSlug = slug) {
    if (forSlug !== slugRef.current) return
    let saved: boolean
    try {
      saved = onSave ? await onSave(text, grade) : true
    } catch {
      saved = false
    }
    if (forSlug !== slugRef.current) return
    setSaveError(!saved)
    if (saved) setPhase({ kind: 'saved', grade, ...(verdict ? { verdict } : {}) })
  }

  async function check() {
    const checkedSlug = slug
    const checkedPage = page
    if (!askModel) {
      setPhase({ kind: 'self', reason: 'Compare with the key points and grade yourself.' })
      return
    }
    setPhase({ kind: 'checking' })
    try {
      const verdict = parseExplainVerdict(await askModel(explainPrompt(checkedPage, text)), checkedPage.keyPoints.length)
      if (checkedSlug !== slugRef.current) return
      if (!verdict) {
        setPhase({ kind: 'self', reason: "The model's reply couldn't be read. Compare with the key points and grade yourself." })
        return
      }
      setPhase({ kind: 'graded', verdict })
      await save(explainGrade(verdict.covered, verdict.correction), verdict, checkedSlug)
    } catch {
      if (checkedSlug !== slugRef.current) return
      setPhase({ kind: 'self', reason: "The model isn't available right now. Compare with the key points and grade yourself." })
    }
  }

  const verdict = phase.kind === 'graded' ? phase.verdict : phase.kind === 'saved' ? phase.verdict : undefined
  const showPoints = phase.kind === 'graded' || phase.kind === 'self' || phase.kind === 'saved'

  return (
    <section className="learn-concept-callout learn-explain-back" aria-label="Explain it back">
      <h3 className="learn-concept-callout-title">Explain it back</h3>
      <label className="learn-concept-pretest-label" htmlFor={inputId}>{`In two sentences, in your own words: what is ${page.title}, and how does it work?`}</label>
      <TextareaInput
        id={inputId}
        label={`In two sentences, in your own words: what is ${page.title}, and how does it work?`}
        className="learn-concept-pretest-guess"
        rows={3}
        value={text}
        disabled={phase.kind === 'checking' || phase.kind === 'saved'}
        onChange={setText}
      />
      {phase.kind === 'writing' || phase.kind === 'checking' ? (
        <div className="learn-concept-worked-actions">
          <TextButton disabled={!text.trim() || phase.kind === 'checking'} onClick={() => void check()}>
            {phase.kind === 'checking' ? 'Checking…' : 'Check my explanation'}
          </TextButton>
        </div>
      ) : null}
      {phase.kind === 'self' ? <p className="learn-explain-note">{phase.reason}</p> : null}
      {showPoints ? (
        <ul className="learn-explain-points" aria-label="Key points">
          {page.keyPoints.map((point, i) => (
            <li key={point} data-covered={verdict ? String(verdict.covered[i]) : undefined}>
              {verdict ? <span className="learn-explain-mark">{verdict.covered[i] ? '✓ ' : '✗ '}</span> : null}
              {point}
            </li>
          ))}
        </ul>
      ) : null}
      {verdict?.correction ? <p className="learn-explain-note"><strong>Correction: </strong>{verdict.correction}</p> : null}
      {phase.kind === 'self' ? (
        <div className="learn-concept-worked-actions" role="group" aria-label="Grade yourself">
          {SELF_GRADES.map(({ label, grade }) => (
            <TextButton key={label} onClick={() => void save(grade)}>{label}</TextButton>
          ))}
        </div>
      ) : null}
      {saveError ? <p className="learn-explain-note" role="alert">Couldn't save your explanation. Try again.</p> : null}
      {phase.kind === 'saved' ? (
        <p className="learn-explain-note" role="status">
          {`Saved. This comes back in review${phase.grade === 'easy' ? ', rarely' : phase.grade === 'again' ? ', soon' : ''}.`}
        </p>
      ) : null}
    </section>
  )
}
