// Physical starting values for the models, used until records take over.
// Ground coordinates: metres, the mölkkaari centre at (0, 0), +y away from it.
//
//   throw direction   from the middle of the release range (stick centre
//                     released between x = -6 and +47 cm → x = +20.5 cm) to the target
//   spreading         a falling skittle tips over in the throw direction and
//                     reaches about FALL_REACH; a pin ahead of it (in the throw
//                     direction) is easy to hit, one beside it less so, one
//                     behind it not at all
//   the stick         (1本狙い) arrives along the throw line, off by the aim
//                     error, and knocks every pin it touches — so a pin with
//                     another in front of it, or right beside it, is hard to
//                     take alone (stickGeometry / stickOutcomes)
//
// The learned models (the method in §8 of the requirements) start from these
// values and move toward what the records show.

import { PIN_SPACING, PIN_RADIUS, STICK_LENGTH, lowFlyRelease } from './field.js'
import { LOW_FLY, HIGH_FLY } from './throwTypes.js'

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

// ---------- the stick meeting the pins (1本狙い) ----------
// The stick comes along the throw line, shifted sideways by e from the
// target's centre; e is the aim error, normal around the aim point with σ.
// It touches a pin whose centre is within STICK_HALF + PIN_RADIUS of its line:
//   横投げ・飛ばし  the stick lies across the line: half-width 11 cm
//   縦投げ          it comes end first: half-width 3 cm
// The stick lands a little short of the target and slides in, so pins up to
// FRONT_REACH in front of the target (and level with it, up to a pin behind)
// are met first or at the same time; pins farther in front are flown over. A
// 低弾道飛ばし skims along the ground and meets every pin in front; a
// 高弾道飛ばし comes down from above and flies over all of them. A pin farther
// behind the target is met only when the stick passes it by.
// Only pins within NEAR_TARGET of the target count.
//
// σ comes from the thrower's reach r (how often they knock an isolated pin):
// r = P(|e| < half-width + pin radius) when aiming at its centre. The thrower
// aims at the middle of the widest gap where only the target is touched.
export const NEAR_TARGET = 0.6 // m between centres
const NARROW_HALF = 0.03 // m: 縦投げ, the stick end first
const FRONT_REACH = 0.2 // m in front of the target: nearer pins are met, farther ones flown over
const TARGET_AFTER_FRONT = 0.5 // a pin in front is hit first: the target falls too this often
const TARGET_WITH_LEVEL = 0.9 // a pin level with it is hit at the same time

/** How a throw type's stick meets the pins. */
export function stickOf(type) {
  if (type === HIGH_FLY) return { key: 'high', half: STICK_LENGTH / 2, front: PIN_SPACING }
  if (type === LOW_FLY) return { key: 'low', half: STICK_LENGTH / 2, front: Infinity, lowFly: true }
  if (typeof type === 'string' && type.includes('縦')) return { key: 'narrow', half: NARROW_HALF, front: FRONT_REACH }
  return { key: 'wide', half: STICK_LENGTH / 2, front: FRONT_REACH }
}

/**
 * The sideways offsets e of the stick, cut where what it touches changes:
 * { H, segs: [{ lo, hi, kind, touched, targetP }] } where kind is
 *   zero   nothing touched
 *   clean  only the target is met first (it falls; the fall may spread)
 *   other  other pins are touched (`touched`); the target falls too with targetP
 */
export function stickGeometry(field, n, type) {
  const t = field.find((p) => p.n === n)
  if (!t) return null
  const st = stickOf(type)
  let rx = RELEASE_REF.x
  if (st.lowFly) {
    const x0 = lowFlyRelease(field, n)
    if (x0 != null) rx = x0
  }
  const ex = t.x - rx
  const ey = t.y
  const len = Math.hypot(ex, ey) || 1
  const ux = ex / len
  const uy = ey / len
  const H = st.half + PIN_RADIUS
  const pins = []
  for (const p of field) {
    if (p.n === n) continue
    const ox = p.x - t.x
    const oy = p.y - t.y
    if (ox > NEAR_TARGET || ox < -NEAR_TARGET || oy > NEAR_TARGET || oy < -NEAR_TARGET) continue
    if (ox * ox + oy * oy > NEAR_TARGET * NEAR_TARGET) continue
    const a = ox * ux + oy * uy // + = behind the target (farther along the throw)
    const l = ox * uy - oy * ux // sideways
    if (a <= PIN_SPACING) {
      // in front, level, or less than a pin behind: the stick meets it with the target
      if (a < -st.front) continue // flown over
      pins.push({ n: p.n, l, a, front: true })
    } else pins.push({ n: p.n, l, a, front: false })
  }
  const m = pins.length
  const cuts = new Float64Array(2 * m + 2)
  cuts[0] = -H
  cuts[1] = H
  for (let i = 0; i < m; i++) {
    cuts[2 * i + 2] = pins[i].l - H
    cuts[2 * i + 3] = pins[i].l + H
  }
  cuts.sort()
  const segs = []
  let prev = null
  let prevMask = 0
  for (let i = 0; i <= cuts.length; i++) {
    const lo = i ? cuts[i - 1] : -Infinity
    const hi = i < cuts.length ? cuts[i] : Infinity
    if (hi - lo < 1e-9) continue
    const e = lo === -Infinity ? hi - 1 : hi === Infinity ? lo + 1 : (lo + hi) / 2
    // what the stick touches at this offset
    const T = Math.abs(e) < H
    let mask = 0 // the pins in front (or level) that it touches
    let ahead = false
    let first = null // the first pin behind
    for (let k = 0; k < m; k++) {
      const p = pins[k]
      if (Math.abs(p.l - e) >= H) continue
      if (p.front) {
        mask |= 1 << p.n
        if (p.a < -PIN_RADIUS) ahead = true
      } else if (!first || p.a < first.a) first = p
    }
    let kind = 'zero'
    let targetP = 0
    if (mask) {
      kind = 'other'
      targetP = T ? (ahead ? TARGET_AFTER_FRONT : TARGET_WITH_LEVEL) : 0
    } else if (T) {
      kind = 'clean'
      targetP = 1
    } else if (first) {
      kind = 'other'
      mask = 1 << first.n
    }
    if (prev && prev.kind === kind && prev.targetP === targetP && prevMask === mask) {
      prev.hi = hi
      continue
    }
    const touched = []
    if (mask) for (let k = 0; k < m; k++) if (mask & (1 << pins[k].n)) touched.push(pins[k].n)
    segs.push((prev = { lo, hi, kind, touched, targetP }))
    prevMask = mask
  }
  return { H, segs }
}

/**
 * The start of a 1本狙い from the stick geometry, for a thrower with reach r
 * and the spread from the target (collateral, collateralOf):
 *   single      [P(only the target), P(nothing), P(anything else)]
 *   failTarget  P(the target fell | anything else)
 *   direct      pin → { fell, notFell }: P(the stick touched it | anything else,
 *               the target fell / did not)
 */
export function stickOutcomes(geo, reach, collateral = 0) {
  const r = Math.min(0.999, Math.max(0.001, reach))
  const sigma = geo.H / probit((1 + r) / 2)
  let aim = 0
  let best = -1
  for (const seg of geo.segs) {
    if (seg.kind !== 'clean') continue
    const mid = (seg.lo + seg.hi) / 2
    const m = normCdf((seg.hi - mid) / sigma) - normCdf((seg.lo - mid) / sigma)
    if (m > best) {
      best = m
      aim = mid
    }
  }
  let clean = 0
  let zero = 0
  let direct = 0
  let fellW = 0
  let notW = 0
  const fellN = new Map()
  const notN = new Map()
  let below = 0 // the CDF at the end of the segment before (they join up)
  for (const seg of geo.segs) {
    const upTo = normCdf((seg.hi - aim) / sigma)
    const p = upTo - below
    below = upTo
    if (p <= 0) continue
    if (seg.kind === 'clean') clean += p
    else if (seg.kind === 'zero') zero += p
    else {
      direct += p
      fellW += p * seg.targetP
      notW += p * (1 - seg.targetP)
      for (const j of seg.touched) {
        fellN.set(j, (fellN.get(j) ?? 0) + p * seg.targetP)
        notN.set(j, (notN.get(j) ?? 0) + p * (1 - seg.targetP))
      }
    }
  }
  const spread = clean * collateral
  const other = direct + spread
  fellW += spread // the target fell first and its fall knocked others
  const pins = new Map()
  for (const j of new Set([...fellN.keys(), ...notN.keys()])) {
    pins.set(j, { fell: fellW > 0 ? (fellN.get(j) ?? 0) / fellW : 0, notFell: notW > 0 ? (notN.get(j) ?? 0) / notW : 0 })
  }
  return {
    single: [clean * (1 - collateral), zero, other],
    failTarget: other > 0 ? fellW / other : 0.5,
    direct: pins,
    notFellPossible: notW > 0,
    aim,
    sigma,
  }
}

/** Share of a thrower's reach that ends as "only the target" here (stand-in, at reach r). */
export function cleanShare(field, n, type, r = 0.8) {
  const geo = stickGeometry(field, n, type)
  if (!geo) return 1
  return stickOutcomes(geo, r, collateralOf(field, n)).single[0] / r
}

// standard normal: CDF (Abramowitz–Stegun 7.1.26) and its inverse (Acklam)
export function normCdf(x) {
  if (x === Infinity) return 1
  if (x === -Infinity) return 0
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z)
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2
}
export function probit(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const lo = 0.02425
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  if (p > 1 - lo) return -probit(1 - p)
  const q = p - 0.5
  const r = q * q
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
}
