import { createDomainContext } from './createDomainContext'
import type { SessionApi } from './SessionContextTypes'

export const [SessionInnerProvider, useSession] = createDomainContext<SessionApi>('SessionProvider')
