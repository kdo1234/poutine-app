import type { LayerHooks } from './kindHooks'
import { teamSaveHooks, type TeamSaveHookContext } from './team.save'
export type TeamHookContext = TeamSaveHookContext
export const teamAppHooks = { ...teamSaveHooks } satisfies LayerHooks<'app', 'team'>
