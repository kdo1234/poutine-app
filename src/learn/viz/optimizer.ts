/**
 * Pure TS optimizer math for `descent-bowl` and `optimizer-race`. No
 * React/DOM imports.
 *
 * `descent-bowl` is the 1-D case: a bowl `loss(x) = x^2` and plain gradient
 * descent, `x' = x - stepSize * 2x`. `optimizer-race` is a 2-D elongated
 * valley (steep in `y`, gentle in `x` — the classic case that makes plain
 * gradient descent zig-zag) run under three optimizers side by side.
 */

// --- descent-bowl (1-D) -----------------------------------------------------

/** `loss(x) = x^2`. */
export function bowlLoss(x: number): number {
  return x * x
}

/** `d/dx x^2 = 2x`. */
function bowlGrad(x: number): number {
  return 2 * x
}

/** One step of gradient descent on the bowl: `x' = x - stepSize * 2x = x * (1 - 2*stepSize)`. */
export function bowlStep(x: number, stepSize: number): number {
  return x - stepSize * bowlGrad(x)
}

/**
 * Whether a given step size makes gradient descent on the bowl diverge
 * (the update factor `|1 - 2*stepSize|` exceeds 1, so successive steps grow
 * without bound rather than settling).
 */
export function bowlDiverges(stepSize: number): boolean {
  return Math.abs(1 - 2 * stepSize) > 1
}

export type BowlStepClass = 'too-small' | 'just-right' | 'overshoot' | 'diverge'

/**
 * Classifies a step size by how it behaves on the bowl: `too-small` crawls
 * in (monotonically, no sign flip), `just-right` settles in a step or two,
 * `overshoot` flips sign each step but still shrinks toward 0, and
 * `diverge` flips sign and grows without bound.
 */
export function classifyBowlStep(stepSize: number): BowlStepClass {
  const factor = 1 - 2 * stepSize
  if (Math.abs(factor) > 1) return 'diverge'
  if (Math.abs(factor) < 0.15) return 'just-right'
  return factor > 0 ? 'too-small' : 'overshoot'
}

// --- optimizer-race (2-D elongated valley) ----------------------------------

export interface Point2 {
  x: number
  y: number
}

/** Curvature along x (gentle) and y (steep) — a narrow valley, the textbook case for optimizer comparisons. */
const VALLEY_CURVATURE = { x: 0.2, y: 3.0 } as const

function valleyGrad(p: Point2): Point2 {
  return { x: 2 * VALLEY_CURVATURE.x * p.x, y: 2 * VALLEY_CURVATURE.y * p.y }
}

/** A learning rate that is stable along the gentle axis but oscillates (without diverging) along the steep one — this is what makes plain gradient descent (and, to a lesser extent, momentum) zig-zag here. */
const RACE_LR = 0.3

/**
 * Adam's update is normalized to roughly `lr` per step regardless of the raw
 * gradient's magnitude, so it needs a smaller learning rate than plain SGD
 * on the same surface to avoid overshooting the gentle axis — this is the
 * one place the race isn't "same lr, different optimizer": each optimizer
 * gets the learning rate that makes it behave the way it's known for.
 */
const ADAM_LR = 0.1

function sgdStep(p: Point2, lr = RACE_LR): Point2 {
  const g = valleyGrad(p)
  return { x: p.x - lr * g.x, y: p.y - lr * g.y }
}

interface MomentumState {
  p: Point2
  v: Point2
}

function initMomentum(p: Point2): MomentumState {
  return { p, v: { x: 0, y: 0 } }
}

function momentumStep(state: MomentumState, lr = RACE_LR, beta = 0.85): MomentumState {
  const g = valleyGrad(state.p)
  const v = { x: beta * state.v.x + g.x, y: beta * state.v.y + g.y }
  const p = { x: state.p.x - lr * v.x, y: state.p.y - lr * v.y }
  return { p, v }
}

interface AdamState {
  p: Point2
  m: Point2
  v: Point2
  t: number
}

function initAdam(p: Point2): AdamState {
  return { p, m: { x: 0, y: 0 }, v: { x: 0, y: 0 }, t: 0 }
}

function adamStep(state: AdamState, lr = ADAM_LR, beta1 = 0.9, beta2 = 0.999, eps = 1e-8): AdamState {
  const g = valleyGrad(state.p)
  const t = state.t + 1
  const m = { x: beta1 * state.m.x + (1 - beta1) * g.x, y: beta1 * state.m.y + (1 - beta1) * g.y }
  const v = { x: beta2 * state.v.x + (1 - beta2) * g.x * g.x, y: beta2 * state.v.y + (1 - beta2) * g.y * g.y }
  const mHat = { x: m.x / (1 - beta1 ** t), y: m.y / (1 - beta1 ** t) }
  const vHat = { x: v.x / (1 - beta2 ** t), y: v.y / (1 - beta2 ** t) }
  const p = {
    x: state.p.x - (lr * mHat.x) / (Math.sqrt(vHat.x) + eps),
    y: state.p.y - (lr * mHat.y) / (Math.sqrt(vHat.y) + eps),
  }
  return { p, m, v, t }
}

export interface OptimizerRaceTrajectories {
  sgd: Point2[]
  momentum: Point2[]
  adam: Point2[]
}

/** Runs all three optimizers from the same start point for `steps` steps, returning each one's path (including the start point at index 0). Each optimizer uses the learning rate that makes it behave as advertised (see `ADAM_LR`). */
export function runOptimizerRace(start: Point2, steps: number, lr = RACE_LR, adamLr = ADAM_LR): OptimizerRaceTrajectories {
  const sgd: Point2[] = [start]
  const momentum: Point2[] = [start]
  const adam: Point2[] = [start]

  let sgdP = start
  let momState = initMomentum(start)
  let adamState = initAdam(start)

  for (let i = 0; i < steps; i++) {
    sgdP = sgdStep(sgdP, lr)
    sgd.push(sgdP)
    momState = momentumStep(momState, lr)
    momentum.push(momState.p)
    adamState = adamStep(adamState, adamLr)
    adam.push(adamState.p)
  }

  return { sgd, momentum, adam }
}

/** Counts how many times consecutive steps flip sign along `axis` — the zig-zag tell. */
export function signFlips(path: Point2[], axis: 'x' | 'y'): number {
  let flips = 0
  for (let i = 2; i < path.length; i++) {
    const before = path[i - 2]
    const middle = path[i - 1]
    const after = path[i]
    if (!before || !middle || !after) continue
    const prevDelta = middle[axis] - before[axis]
    const delta = after[axis] - middle[axis]
    if (prevDelta !== 0 && delta !== 0 && Math.sign(prevDelta) !== Math.sign(delta)) flips++
  }
  return flips
}

export function distanceToOrigin(p: Point2): number {
  return Math.hypot(p.x, p.y)
}
