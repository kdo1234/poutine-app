import type { ReadModelReader } from '../services/readModel/client/types'

/** The survivor this device's current user was merged into (on any device),
 *  or '' when the current user is still a live person or has no redirect.
 *  Rejects when the read model can't answer the redirect read. */
export async function currentUserAfterPersonMerges(
  currentUserId: string,
  readModel: ReadModelReader | null | undefined,
  personExists: (id: string) => boolean | Promise<boolean>,
): Promise<string> {
  if (!currentUserId || await personExists(currentUserId)) return ''
  if (!readModel) return ''
  const redirects = await readModel.query('personRedirects', { ids: [currentUserId] })
  return redirects[currentUserId] ?? ''
}
