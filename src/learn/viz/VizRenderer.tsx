import { useState } from 'react'
import {
  specForVariant,
  validateVizSpec,
  type VizVariant,
  
  
  type BpeStepperParams,
  
  
  
  
  
  
  
  
  
  
  
  type LogitLensParams,
  
  
  
  
  
  type VizSpec,
} from './spec'
import { DistributionViz } from './DistributionViz'
import { MatrixViz } from './MatrixViz'
import { ShapeViz } from './ShapeViz'
import { LineViz } from './LineViz'
import { GraphViz } from './GraphViz'
import { TokensViz } from './TokensViz'
import { BpeStepper } from './BpeStepper'
import { AttentionExplorer } from './AttentionExplorer'
import { BackpropStepper } from './BackpropStepper'
import { KvCache } from './KvCache'
import { DotArrows } from './DotArrows'
import { DescentBowl } from './DescentBowl'
import { OptimizerRace } from './OptimizerRace'
import { RotatingVector } from './RotatingVector'
import { MoeRouter } from './MoeRouter'
import { LatentCache } from './LatentCache'
import { SpeculativeDraft } from './SpeculativeDraft'
import { TokenMap } from './TokenMap'
import { LogitLens } from './LogitLens'
import { PatchGrid } from './PatchGrid'
import { Codebook } from './Codebook'
import { SimilarityGrid } from './SimilarityGrid'
import { Denoise2d } from './Denoise2d'
import { SpectrogramBuilder } from './SpectrogramBuilder'
import { SpacetimePatches } from './SpacetimePatches'
import { Gridworld } from './Gridworld'
import type { ResolveSnapshot } from './resolver'
import './viz.css'

export interface VizRendererProps {
  spec: unknown
  /** Resolves a `source: "snapshot:<id>[:<selector>]"` id (§10.3) from the bundled pack. Forwarded to `matrix`, `distribution`, `attention-explorer`, `token-map` and `logit-lens`. */
  resolveSnapshot?: ResolveSnapshot
}

/**
 * Renders any `VizSpec`. Validates first and shows an error box listing
 * problems instead of rendering a broken primitive.
 */
/** PLAN.md §21: a visual with labelled alternatives ("red in front" / "green in front"): buttons switch the params. */
function VizVariants({ spec, variants, resolveSnapshot }: VizRendererProps & { spec: Record<string, unknown>; variants: VizVariant[] }) {
  const [index, setIndex] = useState(0)
  const selected = variants[index]
  if (!selected) return null
  return (
    <div className="learn-viz-variants">
      <div className="learn-viz-variant-buttons" role="group" aria-label="Show">
        {variants.map((variant, i) => (
          <button
            key={variant.label}
            type="button"
            className="learn-viz-button"
            aria-pressed={i === index}
            data-selected={i === index ? 'true' : 'false'}
            onClick={() => setIndex(i)}
          >
            {variant.label}
          </button>
        ))}
      </div>
      <VizRenderer key={index} spec={specForVariant(spec, selected)} resolveSnapshot={resolveSnapshot} />
    </div>
  )
}

export function VizRenderer({ spec, resolveSnapshot }: VizRendererProps) {
  const errors = validateVizSpec(spec)
  if (errors.length > 0) {
    return (
      <div className="learn-viz-root learn-viz-error-box" role="alert">
        <strong>Invalid visualization spec</strong>
        <ul>
          {errors.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      </div>
    )
  }

  if (typeof spec === 'object' && spec !== null && 'variants' in spec) {
    const withVariants = spec as Record<string, unknown> & { variants: VizVariant[] }
    return <VizVariants spec={withVariants} variants={withVariants.variants} resolveSnapshot={resolveSnapshot} />
  }

  const valid = spec as VizSpec

  if ('bespoke' in valid) {
    const params = valid.params ?? {}
    switch (valid.bespoke) {
      case 'bpe-stepper':
        return <BpeStepper params={params as unknown as BpeStepperParams} />
      case 'attention-explorer':
        return (
          <AttentionExplorer params={params} resolveSnapshot={resolveSnapshot} />
        )
      case 'backprop-stepper':
        return <BackpropStepper params={params} />
      case 'kv-cache':
        return <KvCache params={params} />
      case 'dot-arrows':
        return <DotArrows params={params} />
      case 'descent-bowl':
        return <DescentBowl params={params} />
      case 'optimizer-race':
        return <OptimizerRace params={params} />
      case 'rotating-vector':
        return <RotatingVector params={params} />
      case 'moe-router':
        return <MoeRouter params={params} />
      case 'latent-cache':
        return <LatentCache params={params} />
      case 'speculative-draft':
        return <SpeculativeDraft params={params} />
      case 'token-map':
        return <TokenMap params={params} resolveSnapshot={resolveSnapshot} />
      case 'logit-lens':
        return <LogitLens params={params as LogitLensParams} resolveSnapshot={resolveSnapshot} />
      case 'patch-grid':
        return <PatchGrid params={params} />
      case 'codebook':
        return <Codebook params={params} />
      case 'similarity-grid':
        return <SimilarityGrid params={params} />
      case 'denoise-2d':
        return <Denoise2d params={params} />
      case 'spectrogram-builder':
        return <SpectrogramBuilder params={params} />
      case 'spacetime-patches':
        return <SpacetimePatches params={params} />
      case 'gridworld':
        return <Gridworld params={params} />
      default:
        return null
    }
  }

  switch (valid.primitive) {
    case 'distribution':
      return <DistributionViz params={valid.params} resolveSnapshot={resolveSnapshot} />
    case 'matrix':
      return <MatrixViz params={valid.params} resolveSnapshot={resolveSnapshot} />
    case 'shape':
      return <ShapeViz params={valid.params} />
    case 'line':
      return <LineViz params={valid.params} />
    case 'graph':
      return <GraphViz params={valid.params} />
    case 'tokens':
      return <TokensViz params={valid.params} />
    default:
      return null
  }
}
