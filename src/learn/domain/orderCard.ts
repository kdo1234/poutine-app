/**
 * `order` cards (design §11.1, PLAN.md §14.2 M2): the learner puts the items
 * back into their correct order; exact order → Good, anything else → Again
 * (the reviewer can override). Pure helpers for the shared `OrderCardInput`.
 */
import { fnv1a32 } from '../../domain/fnv1a.ts'
import { seededRandom } from '../../domain/seededRandom.ts'

/**
 * Indices of `items` in a scrambled order that is deterministic for `seed`
 * and never the correct order (for two or more distinct positions).
 */
export function scrambledOrder(itemCount: number, seed: string): number[] {
  const order = Array.from({ length: itemCount }, (_, index) => index)
  const random = seededRandom(fnv1a32(seed)).next
  for (let index = order.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1))
    const moved = order[index] ?? index
    order[index] = order[swap] ?? swap
    order[swap] = moved
  }
  if (itemCount > 1 && order.every((value, index) => value === index)) {
    order.push(order.shift() as number)
  }
  return order
}

/** True when the learner's placed item indices are exactly 0, 1, 2, … (every item, in order). */
export function isExactOrder(placed: readonly number[], itemCount: number): boolean {
  return placed.length === itemCount && placed.every((value, index) => value === index)
}
