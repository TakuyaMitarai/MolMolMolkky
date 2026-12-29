// A quick look one throw ahead: who is likely to win from a state, and what each
// throw is worth by that. The search (lib/mcts.js) uses it
//   - to decide which throws to try first at every node (the priors)
//   - for every throw of a play-out (everyone takes the best one)
//   - to value the state after a candidate's first throw, and a play-out cut off
//
// Who wins (evaluate): each team has a strength u and wins with e^u / Σ e^u. u
// comes from the points it needs, how likely the pin that finishes falls alone
// where it stands now (a pin stuck in the pack is not a finish yet), its misses
// and whether it throws next. The weights (W) were fitted to games of the
// simulator against itself: 2–4 teams, from the first throw to an exact 50.
//
// What a throw is worth (quickActions): success, nothing and "other" weighted by
// the thrower's models, each valued by the state it leaves:
//   single   at every pin — finishing, setting up a finish, or a small step
//   pack     the finishing pin is stuck and 2–6 points are missing: throw at a
//            pack to knock exactly that many pins
// Breaking up the pack is what a single at a pin inside it does.
//
// Pure functions: no Vue, no store.

import { LOW_FLY, GASHA } from './throwTypes.js'
import { PIN_SPACING } from './field.js'
import { FALL_REACH } from './physics.js'
import { singleChances, reachStart, TARGET } from './strategy.js'

const STUCK = 0.5 // the finishing pin falls alone less often than this: other ways are looked at too
const FLOWN = 0.9 // m: a pin that fell stands about this much farther away…
const FLOWN_LONE = 0.93 // …and mostly on its own
const LOOSE = 0.7 // a finishing pin after the pack was broken up: this share of its reach
const PACK_EXACT = [0.3, 0.15] // P(exactly k fall | the stick reaches a pack of k / of more pins)

// weights of a team's strength (fitted, see above)
export const W = {
  points: 7.07, // score / 50
  close: -0.65, // 12 points or fewer missing
  finish: 2.10, // × the chance of the finishing pin
  finishNext: 1.44, // the same, when the team throws next
  next: 0.67, // throws next
  miss1: -0.04,
  miss2: -0.06,
  reach: 6.57, // how well it throws (reach at 5 m)
}

// The type a simulated thrower uses. A low 飛ばし needs a clear lane, which is
// too costly to check on every simulated throw, so its fans fall back to their
// next most used type.
export function greedyType(skill) {
  if (skill.preferredType !== LOW_FLY) return skill.preferredType
  return (skill.usedTypes ?? []).find((t) => t !== LOW_FLY && t !== GASHA) ?? '横投げ'
}

const reach5 = new WeakMap()
function levelOf(skill) {
  let v = reach5.get(skill)
  if (v === undefined) reach5.set(skill, (v = skill.reach(greedyType(skill), 5)))
  return v
}

/** The chance the pin that finishes for this score falls alone (0 when more than 12 are missing). */
export function finishOf(s, score, skill) {
  const need = TARGET - score
  return need >= 1 && need <= 12 ? singleChances(s, need, greedyType(skill), skill).clean : 0
}

/** Strength inputs of a team, in the order of W. */
export function strengthInputs(score, finish, misses, next, level) {
  const close = TARGET - score <= 12 ? 1 : 0
  return [score / TARGET, close, close * finish, next ? close * finish : 0, next ? 1 : 0, misses === 1 ? 1 : 0, misses >= 2 ? 1 : 0, level]
}

function strength(score, finish, misses, next, level) {
  const close = TARGET - score <= 12
  let u = (W.points * score) / TARGET + W.reach * level
  if (close) u += W.close + W.finish * finish
  if (next) u += W.next + (close ? W.finishNext * finish : 0)
  if (misses === 1) u += W.miss1
  else if (misses >= 2) u += W.miss2
  return u
}

/** The share of the win of each team from this state, `next` to throw. */
export function evaluate(s, next, skillOf) {
  const T = s.out.length
  const out = new Float64Array(T)
  let total = 0
  for (let i = 0; i < T; i++) {
    if (s.out[i]) continue
    const sk = skillOf(i)
    total += out[i] = Math.exp(strength(s.scores[i], finishOf(s, s.scores[i], sk), s.misses[i], i === next, levelOf(sk)))
  }
  if (total) for (let i = 0; i < T; i++) out[i] /= total
  return out
}

/** The pins of the pack around pin n (pins a falling neighbour can reach), cached until pins move. */
function packs(s) {
  const c = s.cache
  if (c.packs) return c.packs
  const size = new Int8Array(13)
  const front = new Int8Array(13)
  const seen = new Uint8Array(13)
  const max = PIN_SPACING + FALL_REACH / 2
  for (let n = 1; n <= 12; n++) {
    if (seen[n]) continue
    const group = [n]
    seen[n] = 1
    for (let g = 0; g < group.length; g++) {
      const i = group[g]
      for (let j = 1; j <= 12; j++) {
        if (seen[j]) continue
        const dx = s.xs[i] - s.xs[j]
        const dy = s.ys[i] - s.ys[j]
        if (dx * dx + dy * dy > max * max) continue
        seen[j] = 1
        group.push(j)
      }
    }
    let f = n
    for (const j of group) if (s.ys[j] < s.ys[f]) f = j
    for (const j of group) {
      size[j] = group.length
      front[j] = f
    }
  }
  return (c.packs = { size, front })
}

/**
 * Every throw the quick look considers for team t, each with v = the share of
 * the win it leaves: [{ action, v }], not sorted. `skillOf(team)` → the next
 * thrower of a team (t: the one throwing now).
 */
export function quickActions(s, t, skill, skillOf, nextT) {
  const type = greedyType(skill)
  const score = s.scores[t]
  const need = TARGET - score
  const T = s.out.length
  const level = levelOf(skill)
  const ch = []
  for (let n = 1; n <= 12; n++) ch[n] = singleChances(s, n, type, skill)
  const alone = (points) => (points >= 1 && points <= 12 ? ch[points].clean : 0)
  const flown = (n) => FLOWN_LONE * skill.reach(type, Math.hypot(s.xs[n], s.ys[n]) + FLOWN)

  // the other teams: their strength as things stand, and if their finishing pin flies off
  const others = [] // { need, e, flownE }
  let restE = 0
  for (let i = 0; i < T; i++) {
    if (i === t || s.out[i]) continue
    const sk = skillOf(i)
    const lv = levelOf(sk)
    const next = i === nextT
    const e = Math.exp(strength(s.scores[i], finishOf(s, s.scores[i], sk), s.misses[i], next, lv))
    const nd = TARGET - s.scores[i]
    let flownE = e
    if (nd <= 12) {
      const d = Math.hypot(s.xs[nd], s.ys[nd]) + FLOWN
      flownE = Math.exp(strength(s.scores[i], FLOWN_LONE * sk.reach(greedyType(sk), d), s.misses[i], next, lv))
    }
    others.push({ need: nd, e, flownE })
    restE += e
  }
  // my share once I have `points` and my finishing pin falls alone with chance f
  const share = (points, f, misses, rest) => {
    if (points === TARGET) return 1
    if (misses >= 3) return 0
    const e = Math.exp(strength(points, f, misses, nextT === t, level))
    return e / (e + rest)
  }
  const add = (gain) => (score + gain > TARGET ? 25 : score + gain)
  const zeroV = share(score, alone(need), s.misses[t] + 1, restE)
  const loose = (points) => {
    const left = TARGET - points
    return left >= 1 && left <= 12 ? LOOSE * skill.reach(type, Math.hypot(s.xs[left], s.ys[left])) : 0
  }
  const spreadV = (count) => share(add(count), loose(add(count)), 0, restE)

  const { size, front } = packs(s)
  const list = []
  for (let n = 1; n <= 12; n++) {
    const c = ch[n]
    const points = add(n)
    const left = TARGET - points
    let rest = restE
    for (const o of others) if (o.need === n) rest += o.flownE - o.e
    const good = share(points, left === n ? flown(n) : alone(left), 0, rest)
    // several pins, or another one: a few, or most of the pack it stands in
    const many = Math.max(2, Math.round(size[n] * 0.7))
    const bad = c.other > 0.01 ? 0.4 * spreadV(2) + 0.6 * spreadV(many) : 0
    list.push({ action: { kind: 'single', pins: [n], type }, v: c.clean * good + c.zero * zeroV + c.other * bad })
  }
  // the finishing pin is stuck and k = 2–6 points are missing: exactly k pins
  if (need >= 2 && need <= 6 && ch[need].clean < STUCK) {
    let best = null
    for (let n = 1; n <= 12; n++) {
      if (front[n] !== n || size[n] < need) continue
      const r = reachStart(s, n, type, skill)
      const p = r * (size[n] === need ? PACK_EXACT[0] : PACK_EXACT[1])
      const many = Math.max(2, Math.round(size[n] * 0.7))
      const v = p + (r - p) * (0.4 * spreadV(2) + 0.6 * spreadV(many)) + (1 - r) * zeroV
      if (!best || v > best.v) best = { action: { kind: 'pack', pins: [n], k: need, type }, v }
    }
    if (best) list.push(best)
  }
  return list
}

/** The throw of a play-out: the best one by the quick look. */
export function quickThrow(s, t, skill, skillOf, nextT) {
  let best = null
  for (const a of quickActions(s, t, skill, skillOf, nextT)) if (!best || a.v > best.v) best = a
  return best.action
}
