// Card's app-layer hooks. Names only card (KIND-2).
import type { LayerHooks } from './kindHooks'
import { cardSaveHooks, type CardSaveHookContext } from './card.save'
import { makeCardOrchestrators, type CardOrchestratorContext } from '../orchestrators/cardOrchestrators'

export type CardHookContext = CardOrchestratorContext & CardSaveHookContext

type CardFactory = ReturnType<typeof makeCardOrchestrators>
/** The card functions beyond the hooks, spread onto `kindActions.card`. */
export type CardExtras = Pick<CardFactory, 'cardCreateFromCapture' | 'cardApplyReview'>

export const cardAppHooks = {
  ...cardSaveHooks,
  createObject: (options, ctx) => makeCardOrchestrators(ctx).cardCreateFromButton(options),
  extras: (ctx): CardExtras => {
    const factory = makeCardOrchestrators(ctx)
    return {
      cardCreateFromCapture: factory.cardCreateFromCapture,
      cardApplyReview: factory.cardApplyReview,
    }
  },
} satisfies LayerHooks<'app', 'card'>
