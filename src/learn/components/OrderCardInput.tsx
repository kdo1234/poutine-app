import { useMemo, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { TextButton } from '../../components/TextButton'
import { isExactOrder, scrambledOrder } from '../domain/orderCard.ts'
import { ConceptMarkdown } from './ConceptMarkdown'

export interface OrderCardInputProps {
  /** The items in their correct order. */
  items: readonly string[]
  /** Seeds the scramble so the same card always starts the same way (the card id or learnRef). */
  seed: string
  /** Once checked the order is frozen and each position shows whether it was right. */
  checked: boolean
  /** Called with whether the learner's order is exactly right. */
  /** `order` is the items as the learner placed them, for a mistake card. */
  onCheck: (correct: boolean, order: string[]) => void
  disabled?: boolean
}

/**
 * Tap-to-order input for `order` cards (design §11.1, PLAN.md §14.2 M2),
 * shared by review (`FlashcardReviewPanel`), the quick check
 * (`QuickCheckSheet`) and the warm-up strip. Tap an item in the scrambled
 * pool to append it to "Your order"; tap a placed item to send it back.
 * "Check" compares the order exactly; the caller turns that into a suggested
 * grade (exact → Good, else Again) the reviewer can override.
 */
export function OrderCardInput({ items, seed, checked, onCheck, disabled = false }: OrderCardInputProps): ReactNode {
  const itemText = (index: number): string => items[index] ?? ''
  const scrambled = useMemo(() => scrambledOrder(items.length, seed), [items.length, seed])
  const [placed, setPlaced] = useState<number[]>([])
  const pool = scrambled.filter((index) => !placed.includes(index))
  const correct = isExactOrder(placed, items.length)

  return (
    <div className="learn-order-card">
      <ol className="learn-order-card-placed" aria-label="Your order">
        {placed.map((itemIndex, position) => (
          <li
            key={itemIndex}
            className="learn-order-card-slot"
            data-result={checked ? (itemIndex === position ? 'right' : 'wrong') : undefined}
          >
            <button
              type="button"
              className="button-base button-chip learn-order-card-item"
              aria-label={`Remove “${itemText(itemIndex)}”`}
              disabled={checked || disabled}
              onClick={() => setPlaced((current) => current.filter((value) => value !== itemIndex))}
            >
              <ConceptMarkdown className="learn-order-card-text">{itemText(itemIndex)}</ConceptMarkdown>
            </button>
          </li>
        ))}
      </ol>
      {pool.length > 0 ? (
        <div className="learn-order-card-pool" role="group" aria-label="Items to place">
          {pool.map((itemIndex) => (
            <button
              key={itemIndex}
              type="button"
              className="button-base button-chip learn-order-card-item"
              aria-label={`Place “${itemText(itemIndex)}”`}
              disabled={checked || disabled}
              onClick={() => setPlaced((current) => [...current, itemIndex])}
            >
              <ConceptMarkdown className="learn-order-card-text">{itemText(itemIndex)}</ConceptMarkdown>
            </button>
          ))}
        </div>
      ) : null}
      {!checked ? (
        <div className="learn-order-card-actions">
          <TextButton disabled={disabled || placed.length !== items.length} onClick={() => onCheck(correct, placed.map(itemText))}>Check</TextButton>
          {placed.length > 0 ? (
            <TextButton variant="subtle" icon={<RotateCcw size={14} />} disabled={disabled} onClick={() => setPlaced([])}>Reset</TextButton>
          ) : null}
        </div>
      ) : (
        <div className="learn-order-card-answer" data-correct={correct ? 'true' : 'false'}>
          {correct ? <p className="learn-order-card-verdict">Right order.</p> : (
            <>
              <p className="learn-order-card-verdict">Not quite. The order is:</p>
              <ol className="learn-order-card-correct">
                {items.map((item) => <li key={item}><ConceptMarkdown className="learn-order-card-text">{item}</ConceptMarkdown></li>)}
              </ol>
            </>
          )}
        </div>
      )}
    </div>
  )
}
