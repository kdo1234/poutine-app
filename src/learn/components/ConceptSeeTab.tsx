import { useState, type ReactNode } from 'react'
import { Play } from 'lucide-react'
import { TextButton } from '../../components/TextButton'
import { VizRenderer } from '../viz/VizRenderer'
import { EmptyState } from '../../components/FormAtoms'
import type { LearnPack, PackConcept } from '../domain/packTypes.ts'
import { packSnapshots } from './conceptPageModel.ts'

export interface ConceptSeeTabProps {
  concept: PackConcept
  /**
   * The full pack, so trained-model visuals can resolve a `snapshot:<id>[:selector]` source from
   * `pack.snapshots` (design §10.2/§10.3) via `resolveSnapshot` below. Optional so existing callers keep
   * compiling without passing it.
   */
  pack?: LearnPack
}

export function ConceptSeeTab({ concept, pack }: ConceptSeeTabProps): ReactNode {
  if (!concept.viz) {
    return <EmptyState>No visualization for this concept yet.</EmptyState>
  }
  return <PackVizView spec={concept.viz} pack={pack} playable />
}

/**
 * One visual from the pack, with `snapshot:` sources resolved from `pack.snapshots` (design §10.3).
 * The See tab renders the concept's visual through it; `picture` cards (design §11.1) render theirs
 * the same way in review, the quick check and the warm-up — no kernel is needed.
 */
export function PackVizView({ spec, pack, playable = false }: {
  spec: unknown
  pack?: LearnPack | null
  /** Adds a Play button that builds the chart up step by step (distribution, matrix, line, tokens). */
  playable?: boolean
}): ReactNode {
  const snapshots = pack ? packSnapshots(pack) : {}
  const resolveSnapshot = (id: string) => snapshots[id]
  const [playKey, setPlayKey] = useState(0)
  const viz = <VizRenderer spec={spec} resolveSnapshot={resolveSnapshot} />
  if (!playable || !isPlayablePrimitive(spec)) return viz
  return (
    <div className="learn-viz-playable" data-playing={playKey > 0 ? 'true' : undefined}>
      <div className="learn-viz-playable-bar">
        <TextButton variant="subtle" onClick={() => setPlayKey((key) => key + 1)}>
          <Play size={12} aria-hidden="true" /> {playKey > 0 ? 'Play again' : 'Play'}
        </TextButton>
      </div>
      {/* A new key remounts the chart, which restarts its build-up animation. */}
      <div key={playKey}>{viz}</div>
    </div>
  )
}

const PLAYABLE_PRIMITIVES = new Set(['distribution', 'matrix', 'line', 'tokens'])

/** Charts whose build-up animation is drawn by CSS (see `.learn-viz-playable` in learn.css). */
function isPlayablePrimitive(spec: unknown): boolean {
  const primitive = (spec as { primitive?: unknown } | null)?.primitive
  return typeof primitive === 'string' && PLAYABLE_PRIMITIVES.has(primitive)
}
