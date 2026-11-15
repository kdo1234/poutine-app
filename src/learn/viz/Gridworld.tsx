import { useMemo, useState } from 'react'
import type { GridworldParams } from './spec'
import { ACTION_LEFT, ACTION_RIGHT, corridorMoves, countWorldModel, imagine, playPositions } from './multimodalMath'
import './viz.css'
import { numAt } from './math'
import { TextButton } from '../../components/TextButton'

export interface GridworldProps {
  params: GridworldParams
}

const WIDTH = 5
const ARROWS = ['←', '→']

function pct(p: number): string {
  return `${Math.round(p * 100)}%`
}

/**
 * world-models / interactive-worlds (PLAN.md §15.4): a 5-cell corridor whose model is counted
 * from example moves. `imagine`: press keys and see where you might be, without moving in the real
 * world. `frames`: the same table, played frame by frame as a tiny "game" with no game code.
 */
export function Gridworld({ params }: GridworldProps) {
  const mode = params.mode ?? 'imagine'
  const slipAt = params.slipAt ?? (mode === 'imagine' ? 1 : null)
  const start = params.start ?? (mode === 'imagine' ? 0 : 2)
  const [actions, setActions] = useState<number[]>([])

  const moves = useMemo(() => corridorMoves(WIDTH, slipAt), [slipAt])
  const P = useMemo(() => countWorldModel(moves, WIDTH, 2), [moves])
  const press = (a: number) => setActions((current) => (current.length >= 8 ? current : [...current, a]))

  const controls = (
    <div className="learn-viz-controls">
      <TextButton onClick={() => press(ACTION_LEFT)}>
        ← Left
      </TextButton>
      <TextButton onClick={() => press(ACTION_RIGHT)}>
        Right →
      </TextButton>
      <TextButton disabled={actions.length === 0} onClick={() => setActions([])}>
        Reset
      </TextButton>
    </div>
  )
  const pressed = actions.length > 0 ? actions.map((a) => ARROWS[a]).join(' ') : 'none yet'

  if (mode === 'frames') {
    const positions = playPositions(P, start, actions)
    return (
      <div className="learn-viz-root learn-viz-gridworld">
        {controls}
        <div className="learn-viz-frames" role="group" aria-label="Generated frames">
          {positions.map((position, f) => (
            <div key={f} className="learn-viz-frame-row">
              <span className="learn-viz-frame-label">{f === 0 ? 'start' : `${ARROWS[actions[f - 1] ?? 0]}`}</span>
              {Array.from({ length: WIDTH }, (_, c) => (
                <span key={c} className="learn-viz-frame-pixel" data-lit={c === position} />
              ))}
            </div>
          ))}
        </div>
        <p className="learn-viz-caption">
          {`Keys: ${pressed}. Each new frame is the most likely next frame after the key press, from a table counted from recorded play. Positions: `}
          <strong>{positions.join(' → ')}</strong>
          {'. At the wall the recordings showed no movement, so the model stays put: nothing else knows about walls.'}
        </p>
      </div>
    )
  }

  const belief = imagine(P, start, actions)
  const best = belief.indexOf(Math.max(...belief))
  const slipRow = slipAt !== null && slipAt < WIDTH - 1 ? P[slipAt]?.[ACTION_RIGHT] ?? null : null

  return (
    <div className="learn-viz-root learn-viz-gridworld">
      {controls}
      <div className="learn-viz-belief" role="group" aria-label="Where you might be">
        {belief.map((p, cell) => (
          <div key={cell} className="learn-viz-belief-cell" data-start={cell === start}>
            <div className="learn-viz-belief-bar" style={{ height: `${Math.round(p * 100)}%` }} />
            <span className="learn-viz-belief-label">{`cell ${cell}: ${pct(p)}`}</span>
          </div>
        ))}
      </div>
      <p className="learn-viz-caption">
        {`Imagined keys from cell ${start}: ${pressed}. Most likely now at `}
        <strong>{`cell ${best} (${pct(numAt(belief, best))})`}</strong>
        {'. Nothing moved in the real world: this is the model rolled forward.'}
      </p>
      {slipRow && slipAt !== null ? (
        <p className="learn-viz-caption">
          {`The examples include one slip at cell ${slipAt}, so "right" from there reaches cell ${slipAt + 1} only ${pct(numAt(slipRow, slipAt + 1))} of the time. Every uncertain step spreads the bars out; that is how model errors compound.`}
        </p>
      ) : null}
    </div>
  )
}
