import { safeExternalUrl } from '../../domain/safeExternalUrl'
import { useId, useMemo, useState, type ReactNode } from 'react'
import { CircleHelp } from 'lucide-react'
import { HeightCollapse } from '../../components/Motion'
import { TextButton } from '../../components/TextButton'
import { ObjectLinkButton } from '../../components/ObjectLinkButton'
import type { WorkspaceOpenMode } from '../../app/types'
import { TextareaInput } from '../../components/TextareaInput'
import { EmptyState } from '../../components/FormAtoms'
import type { ContrastEntry, ExplainerKind, ExplainerRef, GlossaryEntry, PackConcept } from '../domain/packTypes.ts'
import { planGlossaryHighlights } from '../domain/glossaryHighlights.ts'
import { splitHowItWorks, splitPictureItAt, stripHiddenCheckBlocks, workedExampleSteps } from '../domain/conceptReadSections.ts'
import { loadStepwise, saveStepwise } from '../domain/readPreferences.ts'
import { ConceptMarkdown } from './ConceptMarkdown'
import { ExplainBack } from './ExplainBack'
import type { ReviewGrade } from '../../domain/spacedRepetition'
import { toConceptPage } from './conceptPageModel.ts'
import { LEECH_LAPSES } from '../../domain/cardScheduling'
import type { StepRecapView } from '../domain/pathNav.ts'
import { feedbackForGuess } from '../feedback/learnFeedback'

export interface ConceptReadCard {
  id: string
  front: string
  back: string
  /** Again count (M4): cards with `lapses ≥ 3` are marked as leeches in the list. */
  lapses?: number
}

/** "This confused me" (PLAN.md §17 item 2): whether a passage is flagged, and a toggle. */
export interface ConceptReadConfusion {
  isFlagged: (section: string, text: string) => boolean
  onToggle: (section: string, text: string) => void
}

export interface ConceptReadTabProps {
  concept: PackConcept
  cards: readonly ConceptReadCard[]
  /** The warm-up strip (PLAN.md §14.2 M3), shown first; the caller renders it only while the concept isn't done. */
  warmUp?: ReactNode
  /** The step recap (PLAN.md §15.3), passed only on the last page of a step. */
  stepRecap?: StepRecapView | null
  /** The pack's glossary (PLAN.md §15.7): other pages' terms get a tooltip at their first use here. */
  glossary?: readonly GlossaryEntry[]
  /** "Explain it back" (PLAN.md §16.1 item 3): asks the configured model; omitted → self-grade. */
  askModel?: (prompt: string) => Promise<string>
  /** Saves an explanation on the page's explain card and applies its grade. */
  onSaveExplanation?: (explanation: string, grade: ReviewGrade) => Promise<boolean>
  /** "What's the difference?" pairs that list this page (PLAN.md §17 item 4). */
  contrasts?: readonly ContrastEntry[]
  /** "This confused me" buttons after each passage; omitted → no buttons. */
  confusion?: ConceptReadConfusion
  /** Mac/iPad: cards render inline at the bottom of Read (PLAN.md §4.3). iPhone lists them via the ⋯ menu instead. */
  showCardsInline: boolean
  cardsExpanded: boolean
  onToggleCardsExpanded: () => void
  onOpenCard: (cardId: string, mode?: WorkspaceOpenMode) => void
}

type ChipId = 'year' | 'paper' | 'source'

/** A passage with a "This confused me" toggle after it (PLAN.md §17 item 2). */
function Flaggable({ confusion, section, text, children }: { confusion?: ConceptReadConfusion; section: string; text: string; children: ReactNode }): ReactNode {
  if (!confusion || !text.trim()) return children
  const flagged = confusion.isFlagged(section, text)
  return (
    <div className="learn-flaggable" data-flagged={flagged ? 'true' : undefined}>
      <div className="learn-flaggable-body">{children}</div>
      <button
        type="button"
        className="button-base learn-flag-button"
        aria-pressed={flagged}
        aria-label="This confused me"
        title={flagged ? 'Marked as confusing. Tap to remove.' : 'This confused me'}
        onClick={() => confusion.onToggle(section, text)}
      >
        <CircleHelp size={14} aria-hidden="true" />
        {flagged ? <span className="learn-flag-label">Flagged</span> : null}
      </button>
    </div>
  )
}

function Chip({ label, expanded, onToggle }: { label: string; expanded: boolean; onToggle: () => void }): ReactNode {
  return (
    <button type="button" className="button-base button-chip learn-concept-chip" aria-expanded={expanded} onClick={onToggle}>
      {label}
    </button>
  )
}

/** "Don't confuse" (PLAN.md §17 item 4): each pair's question first; the answer after a tap, so you try first. */
function ContrastCallout({ contrasts }: { contrasts: readonly ContrastEntry[] }): ReactNode {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set())
  return (
    <section className="learn-concept-callout learn-concept-contrasts" aria-label="Don't confuse">
      <h3 className="learn-concept-callout-title">Don't confuse</h3>
      {contrasts.map((entry) => (
        <div key={entry.id} className="learn-concept-contrast">
          <p className="learn-concept-contrast-question"><strong>{`${entry.a} vs ${entry.b}: `}</strong>{entry.question}</p>
          {shown.has(entry.id) ? (
            <p className="learn-concept-contrast-answer">{entry.answer}</p>
          ) : (
            <TextButton variant="subtle" onClick={() => setShown((current) => new Set(current).add(entry.id))}>
              Show the difference
            </TextButton>
          )}
        </div>
      ))}
    </section>
  )
}

const explainerKindLabel: Record<ExplainerKind, string> = {
  video: 'Video',
  article: 'Article',
  interactive: 'Interactive',
  course: 'Course',
  docs: 'Docs',
  code: 'Code',
}

/** "Learn more elsewhere" (PLAN.md §20): the best-known outside explainers of this concept. */
function ExplainerLinks({ explainers }: { explainers: readonly ExplainerRef[] }): ReactNode {
  return (
    <section className="learn-concept-callout learn-concept-explainers" aria-label="Learn more elsewhere">
      <h3 className="learn-concept-callout-title">Learn more elsewhere</h3>
      <ul className="learn-concept-explainer-list">
        {explainers.map((entry) => (
          <li key={entry.url} className="learn-concept-explainer">
            {/* Pack content is untrusted (SEC-2): a link only for an allowlisted URL. */}
            <a href={safeExternalUrl(entry.url) ?? undefined} target="_blank" rel="noopener noreferrer">{entry.title}</a>
            <span className="learn-concept-explainer-meta">{`${explainerKindLabel[entry.kind]} · ${entry.by}`}</span>
            <span className="learn-concept-explainer-note">{entry.note}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** End-of-step recap (PLAN.md §15.3): what you now know, what's still open, and where it's answered. */
function StepRecapCallout({ view }: { view: StepRecapView }): ReactNode {
  return (
    <section className="learn-concept-callout learn-concept-callout-recap" aria-label={`Step ${view.step.n} recap`}>
      <h3 className="learn-concept-callout-title">{`Step ${view.step.n} recap · ${view.step.title}`}</h3>
      <p className="learn-concept-recap-line"><strong>You now know: </strong>{view.recap.know}</p>
      <p className="learn-concept-recap-line"><strong>Still open: </strong>{view.recap.open}</p>
      {view.next ? <p className="learn-concept-recap-next">{`Next: Step ${view.next.n} · ${view.next.title}`}</p> : null}
    </section>
  )
}

/**
 * Read tab in the v8 order (PLAN.md §12.2/§12.5, criticality.md §5): In one
 * sentence, Picture it, How it works, Worked example, The name, then the
 * year/paper chips. `toConceptPage` adapts either shape of `PackConcept`, so
 * this renders correctly whether the pack has already migrated to v8 fields
 * or is still on v7's explain/math/name — a section simply doesn't render
 * when its content is empty. No "Going deeper": v8 drops proofs and
 * derivations outright; the paper chip is the only "more" affordance.
 */
export function ConceptReadTab({ concept, cards, warmUp, stepRecap, glossary, askModel, onSaveExplanation, contrasts, confusion, showCardsInline, cardsExpanded, onToggleCardsExpanded, onOpenCard }: ConceptReadTabProps): ReactNode {
  const page = useMemo(() => toConceptPage(concept), [concept])
  const picture = useMemo(() => splitPictureItAt(page.picture), [page.picture])
  const how = useMemo(() => splitHowItWorks(page.how), [page.how])
  const steps = useMemo(() => workedExampleSteps(stripHiddenCheckBlocks(page.workedExample)), [page.workedExample])
  // One plan for the whole page, in reading order, so each term is marked only where it first appears.
  const glossaryPlan = useMemo(
    () =>
      planGlossaryHighlights(
        [page.sentence, picture.analogy, picture.breaksDownWhere, how.formula, how.inWords, ...steps, page.nameNote].map((text) => text ?? ''),
        glossary ?? [],
        concept.id,
      ),
    [page.sentence, picture.analogy, picture.breaksDownWhere, how.formula, how.inWords, steps, page.nameNote, glossary, concept.id],
  )
  const [gSentence, gAnalogy, gBreaks, gFormula, gInWords] = glossaryPlan
  const gSteps = glossaryPlan.slice(5, 5 + steps.length)
  const gName = glossaryPlan[5 + steps.length]

  // §16.1 item 1: reveal the worked example one step at a time, so you predict the next number first.
  const [stepwise, setStepwise] = useState(loadStepwise)
  const [revealed, setRevealed] = useState(1)
  // §16.1 item 2: an ungraded guess before reading, shown next to the answer at the end.
  const [guess, setGuess] = useState('')
  const [guessVerdict, setGuessVerdict] = useState<'right' | 'wrong' | null>(null)
  const [seenConceptId, setSeenConceptId] = useState(concept.id)
  if (seenConceptId !== concept.id) {
    setSeenConceptId(concept.id)
    setRevealed(1)
    setGuess('')
  }
  const shownSteps = stepwise ? steps.slice(0, Math.max(1, revealed)) : steps
  const guessId = useId()

  const [openChip, setOpenChip] = useState<ChipId | null>(null)
  const toggleChip = (id: ChipId) => setOpenChip((current) => (current === id ? null : id))

  return (
    <div className="learn-concept-read-tab">
      {warmUp}
      {concept.why ? (
        <Flaggable confusion={confusion} section="Why this matters" text={concept.why}>
          <p className="learn-concept-why">
            <strong>Why this matters: </strong>
            {concept.why}
          </p>
        </Flaggable>
      ) : null}
      {concept.pretest ? (
        <section className="learn-concept-callout learn-concept-pretest" aria-label="Before you read">
          <h3 className="learn-concept-callout-title">Before you read</h3>
          <ConceptMarkdown className="learn-concept-pretest-question">{concept.pretest.question}</ConceptMarkdown>
          <label className="learn-concept-pretest-label" htmlFor={guessId}>Your guess (not graded; the answer is at the end)</label>
          <TextareaInput
            id={guessId}
            label="Your guess (not graded; the answer is at the end)"
            className="learn-concept-pretest-guess"
            rows={2}
            value={guess}
            onChange={(next) => { setGuess(next); setGuessVerdict(null) }}
          />
        </section>
      ) : null}
      {page.sentence ? (
        <Flaggable confusion={confusion} section="In one sentence" text={page.sentence}>
          <ConceptMarkdown className="learn-concept-sentence" glossaryTerms={gSentence}>{page.sentence}</ConceptMarkdown>
        </Flaggable>
      ) : null}

      {page.picture ? (
        <div className="learn-concept-callout learn-concept-callout-picture">
          <h3 className="learn-concept-callout-title">Picture it</h3>
          <Flaggable confusion={confusion} section="Picture it" text={picture.analogy}>
            <ConceptMarkdown className="learn-concept-picture-analogy" glossaryTerms={gAnalogy}>{picture.analogy}</ConceptMarkdown>
          </Flaggable>
          {picture.breaksDownWhere ? (
            <Flaggable confusion={confusion} section="Picture it" text={picture.breaksDownWhere}>
              <ConceptMarkdown className="learn-concept-picture-breaks-down" glossaryTerms={gBreaks}>{picture.breaksDownWhere}</ConceptMarkdown>
            </Flaggable>
          ) : null}
        </div>
      ) : null}

      {page.how ? (
        <div className="learn-concept-section learn-concept-how">
          <h3 className="learn-concept-section-title">How it works</h3>
          <Flaggable confusion={confusion} section="How it works" text={how.formula}>
            <ConceptMarkdown className="learn-concept-how-formula" glossaryTerms={gFormula}>{how.formula}</ConceptMarkdown>
          </Flaggable>
          {how.inWords ? (
            <Flaggable confusion={confusion} section="How it works" text={how.inWords}>
              <ConceptMarkdown className="learn-concept-how-in-words" glossaryTerms={gInWords}>{how.inWords}</ConceptMarkdown>
            </Flaggable>
          ) : null}
        </div>
      ) : null}

      {concept.mistake ? (
        <section className="learn-concept-callout learn-concept-mistake" aria-label="Common mistake">
          <h3 className="learn-concept-callout-title">Common mistake</h3>
          <Flaggable confusion={confusion} section="Common mistake" text={`${concept.mistake.wrong} Actually: ${concept.mistake.right}`}>
            <ConceptMarkdown className="learn-concept-mistake-line">{`**It's tempting to think:** ${concept.mistake.wrong}`}</ConceptMarkdown>
            <ConceptMarkdown className="learn-concept-mistake-line">{`**Actually:** ${concept.mistake.right}`}</ConceptMarkdown>
          </Flaggable>
        </section>
      ) : null}

      {steps.length > 0 ? (
        <div className="learn-concept-worked-example">
          <h3 className="learn-concept-section-title">Worked example</h3>
          <div className="learn-concept-worked-example-body">
            {shownSteps.map((step, index) => (
              <Flaggable key={index} confusion={confusion} section="Worked example" text={step}>
                <ConceptMarkdown className="learn-concept-worked-step" glossaryTerms={gSteps[index]}>{step}</ConceptMarkdown>
              </Flaggable>
            ))}
          </div>
          {stepwise && shownSteps.length < steps.length ? (
            <div className="learn-concept-worked-actions">
              <TextButton onClick={() => setRevealed((count) => count + 1)}>{`Next step (${shownSteps.length} of ${steps.length})`}</TextButton>
              <TextButton onClick={() => setRevealed(steps.length)}>Show all</TextButton>
              <TextButton
                variant="subtle"
                onClick={() => {
                  saveStepwise(false)
                  setStepwise(false)
                }}
              >
                Always show all steps
              </TextButton>
            </div>
          ) : !stepwise && steps.length > 1 ? (
            <div className="learn-concept-worked-actions">
              <TextButton
                variant="subtle"
                onClick={() => {
                  saveStepwise(true)
                  setStepwise(true)
                  setRevealed(1)
                }}
              >
                Reveal step by step
              </TextButton>
            </div>
          ) : null}
        </div>
      ) : null}

      {page.nameNote ? (
        <div className="learn-concept-callout learn-concept-callout-name">
          <h3 className="learn-concept-callout-title">The name</h3>
          <Flaggable confusion={confusion} section="The name" text={page.nameNote}>
            <ConceptMarkdown className="learn-concept-name-note" glossaryTerms={gName}>{page.nameNote}</ConceptMarkdown>
          </Flaggable>
        </div>
      ) : null}

      {concept.realCode ? (
        <section className="learn-concept-callout learn-concept-real-code" aria-label="Real code">
          <h3 className="learn-concept-callout-title">Real code (shown, not run here)</h3>
          <ConceptMarkdown className="learn-concept-real-code-body">{concept.realCode}</ConceptMarkdown>
        </section>
      ) : null}

      {/* Keyed per page (its shown answers reset); the slot prefix keeps it apart from the
          warm-up strip, which is keyed by the same concept and renders in this same body. */}
      {contrasts && contrasts.length > 0 ? <ContrastCallout key={`contrasts:${concept.id}`} contrasts={contrasts} /> : null}

      <div className="learn-concept-chips" role="group" aria-label="Concept notes">
        <Chip label={`${page.year}`} expanded={openChip === 'year'} onToggle={() => toggleChip('year')} />
        {page.paper ? (
          <Chip
            label={page.paper.authors[0] ? `${page.paper.authors[0]} et al.` : 'Paper'}
            expanded={openChip === 'paper'}
            onToggle={() => toggleChip('paper')}
          />
        ) : null}
        {!page.paper && concept.source ? (
          <Chip label={concept.source.by} expanded={openChip === 'source'} onToggle={() => toggleChip('source')} />
        ) : null}
      </div>

      <HeightCollapse open={openChip === 'year'}>
        <p className="learn-concept-chip-detail">{`First appeared in ${page.year}.`}</p>
      </HeightCollapse>
      {page.paper ? (
        <HeightCollapse open={openChip === 'paper'}>
          <div className="learn-concept-chip-detail learn-concept-paper-detail">
            <p><strong>{page.paper.title}</strong></p>
            <p>{page.paper.authors.join(', ')}</p>
            <p>{page.paper.venue}{page.paper.year ? ` (${page.paper.year})` : ''}</p>
            {page.paper.arxiv ? <p>arXiv:{page.paper.arxiv}</p> : null}
            {page.paper.doi ? <p>DOI:{page.paper.doi}</p> : null}
          </div>
        </HeightCollapse>
      ) : null}

      {!page.paper && concept.source ? (
        <HeightCollapse open={openChip === 'source'}>
          <div className="learn-concept-chip-detail learn-concept-paper-detail">
            <p><a href={safeExternalUrl(concept.source.url) ?? undefined} target="_blank" rel="noopener noreferrer">{concept.source.title}</a></p>
            <p>{concept.source.by}{concept.source.year ? ` (${concept.source.year})` : ''}</p>
          </div>
        </HeightCollapse>
      ) : null}

      {concept.explainers && concept.explainers.length > 0 ? <ExplainerLinks explainers={concept.explainers} /> : null}

      {concept.keyPoints && concept.keyPoints.length > 0 ? (
        <ExplainBack
          slug={concept.id}
          page={{ title: concept.title, sentence: page.sentence, how: page.how, keyPoints: concept.keyPoints }}
          askModel={askModel}
          onSave={onSaveExplanation}
        />
      ) : null}

      {concept.pretest ? (
        <section className="learn-concept-callout learn-concept-pretest-answer" aria-label="Before you read: the answer">
          <h3 className="learn-concept-callout-title">Before you read, you were asked</h3>
          <ConceptMarkdown className="learn-concept-pretest-question">{concept.pretest.question}</ConceptMarkdown>
          {guess.trim() ? <p className="learn-concept-pretest-line"><strong>You guessed: </strong>{guess.trim()}</p> : null}
          <p className="learn-concept-pretest-line"><strong>Answer: </strong>{concept.pretest.answer}</p>
          {guess.trim() ? (
            guessVerdict === null ? (
              <div className="learn-concept-pretest-verdict" role="group" aria-label="Were you right?">
                <TextButton onClick={() => { feedbackForGuess(true); setGuessVerdict('right') }}>I was right</TextButton>
                <TextButton onClick={() => { feedbackForGuess(false); setGuessVerdict('wrong') }}>Not quite</TextButton>
              </div>
            ) : (
              <p className="learn-concept-pretest-line learn-concept-pretest-verdict-note" data-verdict={guessVerdict}>
                {guessVerdict === 'right' ? 'Nice call: you guessed it before reading.' : 'Now you know, and a wrong guess first helps it stick.'}
              </p>
            )
          ) : null}
        </section>
      ) : null}

      {stepRecap ? <StepRecapCallout view={stepRecap} /> : null}

      {showCardsInline ? (
        <div className="learn-concept-cards-section">
          {/* Before the concept is done its cards exist only in the pack, so show those questions
              rather than an empty list — the point of opening this is to read the cards. */}
          <TextButton onClick={onToggleCardsExpanded}>
            {`${cardsExpanded ? 'Hide' : 'Show'} cards (${cards.length > 0 ? cards.length : concept.cards.length})`}
          </TextButton>
          <HeightCollapse open={cardsExpanded}>
            {concept.cards.length === 0 ? (
              <EmptyState>This concept has no cards.</EmptyState>
            ) : (
              <>
                <ul className="learn-concept-card-list">
                  {(cards.length > 0
                    ? cards.map((card) => ({ key: card.id, id: card.id, front: card.front, back: card.back, lapses: card.lapses ?? 0 }))
                    : concept.cards.map((card, index) => ({ key: `${concept.id}#${index}`, id: null, front: card.front, back: card.back, lapses: 0 }))
                  ).map((card) => (
                    <li key={card.key} className="learn-concept-card-row">
                      {card.id === null ? (
                        <div className="learn-concept-card-preview">
                          <ConceptMarkdown className="learn-concept-card-front">{card.front}</ConceptMarkdown>
                          <ConceptMarkdown className="learn-concept-card-back">{card.back}</ConceptMarkdown>
                        </div>
                      ) : (
                        <ObjectLinkButton unwrappedChildren target={{ kind: 'card', id: card.id, title: card.front }} onOpen={(mode) => onOpenCard(card.id, mode)}>
                          <ConceptMarkdown className="learn-concept-card-front">{card.front}</ConceptMarkdown>
                          <ConceptMarkdown className="learn-concept-card-back">{card.back}</ConceptMarkdown>
                          {card.lapses >= LEECH_LAPSES ? (
                            <span className="learn-badge learn-badge-leech" title={`Missed ${card.lapses} times — relearn this page or what it builds on`}>
                              {`leech · missed ${card.lapses}×`}
                            </span>
                          ) : null}
                        </ObjectLinkButton>
                      )}
                    </li>
                  ))}
                </ul>
                {cards.length === 0 && (
                  <p className="learn-concept-cards-note">
                    {`${concept.cards.length === 1 ? 'This card joins' : `These ${concept.cards.length} cards join`} your review queue once you finish this concept.`}
                  </p>
                )}
              </>
            )}
          </HeightCollapse>
        </div>
      ) : null}
    </div>
  )
}
