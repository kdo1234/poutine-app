import type { MessageBoxOptions } from 'electron'
import type { ConfirmDestructiveOptions, ConfirmDestructiveResult } from '../src/platform/platformApiTypes'

/**
 * CW1: the Mac's destructive confirm. A warning message box whose title and message are
 * separate and whose first button names the action ("Delete", "Restore"); Cancel is the
 * default and the Escape answer. A merge passes `choices` (titles): Return keeps
 * `defaultChoice`, and Cancel stays the Escape answer. The options come from the renderer,
 * so anything that is not a non-empty title and message is refused (no box, not confirmed).
 */
export function destructiveConfirmMessageBox(input: unknown): MessageBoxOptions | null {
  return parseDestructiveConfirm(input)?.options ?? null
}

/** Shows the box through `show` (main passes the sender's window as its parent). */
export async function confirmDestructiveInMain(
  input: unknown,
  show: (options: MessageBoxOptions) => Promise<{ response: number }>,
): Promise<ConfirmDestructiveResult> {
  const parsed = parseDestructiveConfirm(input)
  if (!parsed) return { confirmed: false }
  const { response } = await show(parsed.options)
  if (parsed.choiceCount === 0) return { confirmed: response === 0 }
  if (Number.isInteger(response) && response >= 0 && response < parsed.choiceCount) return { confirmed: true, choice: response }
  return { confirmed: false }
}

type ParsedConfirm = { options: MessageBoxOptions; choiceCount: number }

function parseDestructiveConfirm(input: unknown): ParsedConfirm | null {
  if (!input || typeof input !== 'object') return null
  const { title, message, confirmTitle, cancelTitle, choices, defaultChoice } = input as Partial<Record<keyof ConfirmDestructiveOptions, unknown>>
  if (!nonEmptyText(title) || !nonEmptyText(message)) return null
  if (choices !== undefined) {
    const labels = choiceLabels(choices)
    if (!labels) return null
    const preferred = integerInRange(defaultChoice, labels.length) ?? 0
    return {
      choiceCount: labels.length,
      options: {
        type: 'warning',
        message: title,
        detail: message,
        buttons: [...labels, nonEmptyText(cancelTitle) ? cancelTitle : 'Cancel'],
        defaultId: preferred,
        cancelId: labels.length,
        noLink: true,
      },
    }
  }
  return {
    choiceCount: 0,
    options: {
      type: 'warning',
      message: title,
      detail: message,
      buttons: [nonEmptyText(confirmTitle) ? confirmTitle : 'Delete', nonEmptyText(cancelTitle) ? cancelTitle : 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    },
  }
}

function choiceLabels(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const labels: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) return null
    labels.push(item)
  }
  return labels
}

function integerInRange(value: unknown, length: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < length ? value : null
}

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
