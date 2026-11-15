import { Suspense, useState, type ReactNode } from 'react'
import { CodeTextEditor } from '../../components/lazyEditors'
import { TextButton } from '../../components/TextButton'
import { ProgressIndicator } from '../../components/FormAtoms'
import type { LearnPack, PackRebuild } from '../domain/packTypes.ts'
import { kernelFailureText, type KernelClient } from '../kernel/kernelClient'
import type { KernelTestErrorInfo } from '../kernel/kernelProtocol'
import { ErrorOutput } from '../notebook/ErrorOutput'
import { ConceptMarkdown } from './ConceptMarkdown'
import { CelebrationBurst } from '../feedback/CelebrationBurst'
import { useCelebration } from '../feedback/useCelebration'
import { feedbackForFailedCheck, feedbackForSolved } from '../feedback/learnFeedback'

export interface RebuildViewProps {
  pack: LearnPack
  rebuild: PackRebuild
  kernel: KernelClient
  /** True once this rebuild has a review card (you've done it before). */
  done: boolean
  onOpenConcept: (slug: string) => void
  /**
   * Records the attempt: creates the rebuild's review card if needed and grades it (PLAN.md §17 item 5).
   * Called once per visit: on the first pass, or when you open the solution first.
   */
  onRecord: (outcome: { passed: boolean; hintsUsed: number; sawSolution: boolean }) => Promise<boolean>
}

interface CheckState {
  checking: boolean
  passed?: boolean
  message?: string
  error?: KernelTestErrorInfo
}

/**
 * "Rebuild from memory" (PLAN.md §17 item 5): a blank cell, a task, hidden tests, hints unlocked one
 * at a time, and the solution once you've tried. Recalling a whole procedure makes it stick.
 */
export function RebuildView({ pack, rebuild, kernel, done, onOpenConcept, onRecord }: RebuildViewProps): ReactNode {
  const [code, setCode] = useState(rebuild.starter)
  const [check, setCheck] = useState<CheckState | null>(null)
  const [hintsShown, setHintsShown] = useState(0)
  const [solutionShown, setSolutionShown] = useState(false)
  const [recorded, setRecorded] = useState(false)
  const [recordFailed, setRecordFailed] = useState(false)
  // Whether you'd done it before opening it now: passing now creates the card, which shouldn't change the note.
  const [doneBefore, setDoneBefore] = useState(done)
  const celebration = useCelebration()

  const [seenRebuild, setSeenRebuild] = useState(rebuild)
  if (seenRebuild !== rebuild) {
    setSeenRebuild(rebuild)
    // Whether it was done before opening is read when another rebuild opens.
    setDoneBefore(done)
    setCode(rebuild.starter)
    setCheck(null)
    setHintsShown(0)
    setSolutionShown(false)
    setRecorded(false)
    setRecordFailed(false)
  }

  const titleFor = (slug: string) => pack.concepts.find((concept) => concept.id === slug)?.title ?? slug

  async function record(passed: boolean, sawSolution: boolean) {
    if (recorded) return
    setRecorded(true)
    const ok = await onRecord({ passed, hintsUsed: hintsShown, sawSolution })
    setRecordFailed(!ok)
    if (!ok) setRecorded(false)
  }

  async function runCheck() {
    setCheck({ checking: true })
    let result: Awaited<ReturnType<KernelClient['test']>>
    try {
      result = await kernel.test(`rebuild:${rebuild.id}`, code, rebuild.test)
    } catch (error) {
      setCheck({ checking: false, passed: false, message: kernelFailureText(error) })
      return
    }
    setCheck({ checking: false, passed: result.passed, ...(result.message ? { message: result.message } : {}), ...(result.error ? { error: result.error } : {}) })
    celebration.show(result.passed ? feedbackForSolved() : feedbackForFailedCheck())
    if (result.passed) await record(true, solutionShown)
  }

  const tried = check !== null && !check.checking

  return (
    <div className="learn-rebuild screen-content learn-feedback-host">
      <CelebrationBurst {...celebration.burst} />
      <h3 className="learn-rebuild-title">{`Rebuild from memory · ${rebuild.title}`}</h3>
      <ConceptMarkdown className="learn-rebuild-prompt">{rebuild.prompt}</ConceptMarkdown>
      <p className="learn-rebuild-pages">
        {'Draws on: '}
        {rebuild.pages.map((slug, index) => (
          <span key={slug}>
            {index > 0 ? ', ' : ''}
            <TextButton className="learn-rebuild-page" onClick={() => onOpenConcept(slug)}>{titleFor(slug)}</TextButton>
          </span>
        ))}
      </p>
      {doneBefore ? <p className="learn-rebuild-note">You've rebuilt this before. Try it again without looking back at the pages.</p> : null}

      <Suspense fallback={<ProgressIndicator label="Loading editor…" />}>
        <CodeTextEditor ariaLabel="Your code" language="python" value={code} onChange={setCode} autoGrow />
      </Suspense>

      <div className="learn-rebuild-actions">
        <TextButton disabled={check?.checking} onClick={() => void runCheck()}>{check?.checking ? 'Checking…' : 'Check'}</TextButton>
        {hintsShown < rebuild.hints.length ? (
          <TextButton variant="subtle" onClick={() => setHintsShown((count) => count + 1)}>
            {`Hint (${hintsShown + 1} of ${rebuild.hints.length})`}
          </TextButton>
        ) : null}
        {!solutionShown ? (
          <TextButton
            variant="subtle"
            disabled={!tried}
            title={tried ? undefined : 'Check your attempt first'}
            onClick={() => {
              setSolutionShown(true)
              if (!check?.passed) void record(false, true)
            }}
          >
            Show solution
          </TextButton>
        ) : null}
        <TextButton variant="subtle" onClick={() => { setCode(rebuild.starter); setCheck(null) }}>Start over</TextButton>
      </div>

      {hintsShown > 0 ? (
        <ol className="learn-rebuild-hints" aria-label="Hints">
          {rebuild.hints.slice(0, hintsShown).map((hint) => (
            <li key={hint}><ConceptMarkdown>{hint}</ConceptMarkdown></li>
          ))}
        </ol>
      ) : null}

      {check && !check.checking ? (
        check.passed ? (
          <p className="learn-rebuild-result" role="status">
            {solutionShown
              ? 'It passes. You saw the solution first, so it comes back in review soon.'
              : hintsShown > 0
                ? 'Rebuilt, with hints. It comes back in review in a few days.'
                : 'Rebuilt from memory. It comes back in review later.'}
          </p>
        ) : (
          <div className="learn-rebuild-result" role="alert">
            <p>{check.message ?? 'Not yet: the check failed.'}</p>
            {check.error ? (
              <ErrorOutput
                ename={check.error.ename}
                evalue={check.error.evalue}
                traceback={check.error.traceback}
                context={{ cells: [], exercise: { starter: rebuild.starter, code } }}
              />
            ) : null}
          </div>
        )
      ) : null}
      {recordFailed ? <p className="learn-rebuild-note" role="alert">Couldn't save this rebuild's review card. Try Check again.</p> : null}

      {solutionShown ? (
        <section className="learn-rebuild-solution" aria-label="Solution">
          <h4 className="learn-rebuild-solution-title">Solution</h4>
          <ConceptMarkdown>{'```python\n' + rebuild.solution.trimEnd() + '\n```'}</ConceptMarkdown>
        </section>
      ) : null}
    </div>
  )
}
