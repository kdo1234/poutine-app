import { portableNoteMarkdown } from '../domain/portableNoteMarkdown'
import { queryPoutineViewResult } from './poutineViewQuery'
import type { ReadModelListQuerySource } from './readModelListRows'
import { isAbortError } from '../domain/errors'

/** Note Share handoff (X14). Cancelling the share sheet is not a failure. */

/**
 * Text for iPhone/iPad Share and the Mac Share and Markdown export (NF14).
 * Object links become live titles. A view block becomes the plain-text table
 * of the same read-model query the block renders.
 */
export function portableSharedNote(args: {
  body: string
  titleForId?: (id: string) => string | undefined
  readModel: ReadModelListQuerySource | null | undefined
  today: string
  currentUserId?: string
}): string {
  return portableNoteMarkdown(args.body, args.titleForId, (spec) => queryPoutineViewResult(args.readModel, spec, {
    today: args.today,
    ...(args.currentUserId ? { currentUserId: args.currentUserId } : {}),
  }))
}

function isShareAbort(error: unknown) {
  return isAbortError(error)
}

export async function shareNoteText(args: {
  title: string
  text: string
  share?: (data: { title?: string; text?: string }) => Promise<void>
  writeText?: (text: string) => Promise<void>
  onCopied: () => void
  onFailed: () => void
}) {
  if (args.share) {
    try {
      await args.share({ title: args.title, text: args.text })
    } catch (error) {
      if (!isShareAbort(error)) args.onFailed()
    }
    return
  }
  if (!args.writeText) {
    args.onFailed()
    return
  }
  try {
    await args.writeText(args.text)
    args.onCopied()
  } catch {
    args.onFailed()
  }
}
