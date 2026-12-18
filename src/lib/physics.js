// Physical starting values for the models, used until records take over.
// Ground coordinates: metres, the mölkkaari centre at (0, 0), +y away from it.
//
//   throw direction   from the middle of the release range (stick centre
//                     released between x = -6 and +47 cm → x = +20.5 cm) to the target
//   spreading         a falling skittle tips over in the throw direction and
//                     reaches about FALL_REACH; a pin ahead of it (in the throw
//                     direction) is easy to hit, one beside it less so, one
//                     behind it not at all
//
// The learned models (the method in §8 of the requirements) start from these
// values and move toward what the records show.

import { PIN_SPACING } from './field.js'

export const RELEASE_REF = Object.freeze({ x: 0.205, y: 0 })
export const FALL_REACH = 0.2 // m: how far a falling skittle reaches (the user's setting)
const AHEAD_TOUCHING = 0.8 // chance to knock a touching pin straight ahead

/** Unit vector of the throw at a target (from the middle of the release range). */
export function throwDirection(tx, ty) {
  const dx = tx - RELEASE_REF.x
  const dy = ty - RELEASE_REF.y
  const len = Math.hypot(dx, dy) || 1
  return { ux: dx / len, uy: dy / len }
}

/** Chance that at least one other pin falls when pin n of `field` ([{n,x,y}]) falls. */
export function collateralOf(field, n) {
  const t = field.find((p) => p.n === n)
  if (!t) return 0
  const { ux, uy } = throwDirection(t.x, t.y)
  let keep = 1
  for (const p of field) if (p.n !== n) keep *= 1 - spreadPrior(p.x - t.x, p.y - t.y, ux, uy)
  return 1 - keep
}

/**
 * How well the offset (dx, dy) from a pin lines up with the throw direction:
 * +1 straight ahead (farther along the throw), 0 beside, -1 behind.
 */
export function alignment(dx, dy, ux, uy) {
  const d = Math.hypot(dx, dy)
  return d ? (dx * ux + dy * uy) / d : 1
}

/**
 * Starting value of the spreading model: the chance that a falling pin knocks
 * over another pin at offset (dx, dy) from it, given the throw direction.
 */
// beyond this offset (on either axis) a falling pin cannot reach
export const FAR = PIN_SPACING + FALL_REACH
export function spreadPrior(dx, dy, ux, uy) {
  if (dx > FAR || dx < -FAR || dy > FAR || dy < -FAR) return 0 // most pairs: far apart
  const d = Math.sqrt(dx * dx + dy * dy)
  const gap = d > PIN_SPACING ? d - PIN_SPACING : 0
  if (gap >= FALL_REACH) return 0
  const h = d ? (1 + (dx * ux + dy * uy) / d) / 2 : 1
  return AHEAD_TOUCHING * h * h * (1 - gap / FALL_REACH) // ahead 1, beside 0.25, behind 0
}
