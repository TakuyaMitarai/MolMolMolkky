// The strategy simulation for the demo: one throw at a time, with the learned
// models (lib/learning.js) and where the fallen pins land (lib/flight.js), the
// candidate throws, and how the results are named. The search over whole
// games — Monte Carlo tree search, played out to an exact 50 — is lib/mcts.js.
//
//   - all geometry uses ground coordinates with the throwing position at (0, 0)
//   - the state: pin positions, scores, misses in a row, who is out
//
// One throw (methodology: §8 of the requirements). Every aimed throw ends in
// one of three ways, with probabilities from the learned models (lib/learning.js;
// with no records they equal the stand-in):
//   success   1本狙い at n: only n falls (n points)
//             k本狙い at a group of k pins: exactly k pins fall (k points)
//   zero      nothing falls (a miss)
//   other     anything else: more or fewer pins, or another pin instead
//     reach   P(the stick reaches the (front) pin) = the player's success rate
//             at that distance ÷ (1 − how crowded their targets usually were)
// Which pins fall within "other" (and within "success" for k本狙い) comes from
// the physics: 1本狙い — did n fall too, which pins near it were hit, then the
// fall spreads; k本狙い — the stick meets the front pin (or misses it and hits
// one near it) and the fall spreads, drawn again until it matches the outcome.
//
// Pure functions: no Vue, no store.

import { clampToCourt, canLowFly, PIN_SPACING } from './field.js'
import { GASHA, LOW_FLY, HIGH_FLY, isFly } from './throwTypes.js'
import { greedyType } from './lookahead.js'
import { FALL_REACH, NEAR_TARGET, stickGeometry, stickOf } from './physics.js'
import {
  predict,
  predict3,
  targetContext,
  startValues,
  failPinStart,
  failPinInputs,
  pinInputs,
  relation,
  direction,
  groupContext,
  groupOutcomes,
  mixStart,
  GATE,
  MISS_GATE,
} from './learning.js'

export const TARGET = 50
const FAR_LEARN = GATE + PIN_SPACING // quick box test before the exact gap
const MIN_TOTAL_FOR_SHARE = 300 // throws recorded before rare types are dropped
const MIN_TYPE_SHARE = 0.01 // a type under 1 % of all throws is not suggested
const MAX_GROUP = 6 // k本狙い: the most pins aimed at once
const GROUPS_PER_K = 2 // k本狙い: the best groups kept per k and type before the look-ahead
const PACK_DRAWS = 60 // physics draws of a k本狙い inside the search (200 for a candidate)
const REDRAWS = 40 // draws of the physics to match an outcome before falling back

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const pct = (p) => Math.round(p * 100)

export function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gauss(rng) {
  const u = Math.max(rng(), 1e-12)
  const v = rng()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}


// ----- the learned models (lib/learning.js) -----
// Each model starts from the physics stand-in and is corrected by the records;
// with no records it says exactly what the stand-in says. `skill.learned`
// picks the models of the thrower (their own after 20 一品狙い of a type).

const MAX_REACH = 0.97 // nobody reaches the pin every time

/** P(the stick reaches pin n), stand-in: the player's reach of an isolated pin at its distance (skill.js). */
export function reachStart(s, n, type, skill) {
  return Math.min(MAX_REACH, skill.reach(type, Math.hypot(s.xs[n], s.ys[n])))
}

const newCache = () => ({ field: null, ctx: new Array(13), geo: new Map(), ch: new Map(), groups: new Map(), mch: new Map(), packs: null })

/**
 * After the pins in `moved` went from (ox, oy) to where they are now: a fresh
 * cache that keeps what is known about every target far from all of them (only
 * pins within CONTEXT_REACH of a target count). A 低弾道飛ばし looks at the whole
 * lane, so it is worked out again.
 */
const MAX_THROWERS = 24 // skill models worth carrying over
const CONTEXT_REACH = Math.max(NEAR_TARGET, MISS_GATE, GATE + PIN_SPACING) + 1e-6
function refreshCache(s, moved, ox, oy) {
  const old = s.cache
  s.cache = null
  if (!old || !old.ch.size || old.ch.size > MAX_THROWERS) return
  const { xs, ys } = s
  let keep = 0
  for (let n = 1; n <= 12; n++) {
    let near = false
    for (const j of moved) {
      const inBox = (x, y) => Math.abs(x - xs[n]) <= CONTEXT_REACH && Math.abs(y - ys[n]) <= CONTEXT_REACH
      if (j === n || inBox(ox[j], oy[j]) || inBox(xs[j], ys[j])) {
        near = true
        break
      }
    }
    if (!near) keep |= 1 << n
  }
  if (!keep) return
  const c = (s.cache = newCache())
  for (let n = 1; n <= 12; n++) if (keep & (1 << n)) c.ctx[n] = old.ctx[n]
  for (const [skill, byType] of old.ch) {
    const types = new Map()
    for (const [type, row] of byType) {
      if (type === LOW_FLY) continue
      const r = new Array(13)
      for (let n = 1; n <= 12; n++) if (keep & (1 << n)) r[n] = row[n]
      types.set(type, r)
    }
    c.ch.set(skill, types)
  }
}

// the field as [{ n, x, y }] and each target's surroundings, cached until pins move
function fieldOf(s) {
  if (!s.cache) s.cache = newCache()
  if (!s.cache.field) {
    const f = []
    for (let n = 1; n <= 12; n++) f.push({ n, x: s.xs[n], y: s.ys[n] })
    s.cache.field = f
  }
  return s.cache
}
function contextOf(s, n) {
  const c = fieldOf(s)
  if (!c.ctx[n]) c.ctx[n] = targetContext(c.field, n)
  return c.ctx[n]
}
// what the stick of this type touches around pin n (physics.js), cached like the context
function geometryOf(s, n, type) {
  const c = fieldOf(s)
  const key = stickOf(type).key + n
  if (!c.geo.has(key)) c.geo.set(key, stickGeometry(c.field, n, type))
  return c.geo.get(key)
}

/**
 * A 1本狙い at pin n by this thrower: { clean, zero, other, failTarget, collateral, ctx }.
 *   clean / zero / other   P(only n falls) / P(nothing) / P(anything else)
 *   failTarget             P(n fell too | other)
 *   collateral             physics: chance others fall when n falls
 */
export function singleChances(s, n, type, skill) {
  const c = fieldOf(s)
  let byType = c.ch.get(skill)
  if (!byType) c.ch.set(skill, (byType = new Map()))
  let row = byType.get(type)
  if (!row) byType.set(type, (row = new Array(13)))
  if (row[n]) return row[n]
  const ctx = contextOf(s, n)
  const L = skill.learned
  const start = startValues(ctx, reachStart(s, n, type, skill), geometryOf(s, n, type))
  const [clean, zero, other] = predict3(L?.single(type), start.single, ctx.successX)
  const failTarget = predict(L?.failTarget(type), start.failTarget, ctx.failTargetX)
  row[n] = { clean, zero, other, failTarget, collateral: ctx.collateral, ctx, start }
  return row[n]
}

/**
 * A k本狙い at a group of pins by this thrower:
 * { clean, zero, other, reach, g } — clean = P(exactly k pins fall).
 */
export function multiChances(s, pins, type, skill, draws = undefined) {
  const c = fieldOf(s)
  const key = pins.join(',')
  let grp = c.groups.get(key)
  if (!grp) {
    const g = groupContext(c.field, pins)
    grp = { g, out: g ? groupOutcomes(c.field, g, draws) : null }
    c.groups.set(key, grp)
  }
  if (!grp.g) return null
  let byType = c.mch.get(skill)
  if (!byType) c.mch.set(skill, (byType = new Map()))
  const tk = type + '|' + key
  if (byType.has(tk)) return byType.get(tk)
  const reach = reachStart(s, grp.g.front, type, skill)
  const [clean, zero, other] = predict3(skill.learned?.multi(type), mixStart(grp.out, reach), grp.g.x)
  const ch = { clean, zero, other, reach, g: grp.g }
  byType.set(tk, ch)
  return ch
}

// Let the fall spread from the pins in `queue`: each fallen pin tips toward the
// throw and may knock the standing pins near it (the spread model). `src[j]`
// records which pin knocked j over (for where j lands).
function spreadFall(s, fallen, queue, model, rng, src) {
  const down = new Set(fallen)
  const { xs, ys } = s
  while (queue.length) {
    const i = queue.shift()
    const [ux, uy] = direction(xs[i], ys[i])
    for (let j = 1; j <= 12; j++) {
      if (down.has(j)) continue
      const dx = xs[j] - xs[i]
      const dy = ys[j] - ys[i]
      if (dx > FAR_LEARN || dx < -FAR_LEARN || dy > FAR_LEARN || dy < -FAR_LEARN) continue
      const rel = relation(dx, dy, ux, uy)
      if (rel.gap > GATE) continue
      if (rng() < predict(model, rel.prior, pinInputs(rel))) {
        down.add(j)
        fallen.push(j)
        queue.push(j)
        if (src) src[j] = i
      }
    }
  }
}

// a 1本狙い that ended in "other": did n fall, and which pins around it fell
// first-hand? Something other than n alone fell, so at least one pin near it did.
function otherSingle(s, n, type, skill, ch, rng, src) {
  const L = skill.learned
  const pinModel = L?.failPin(type)
  const { ctx } = ch
  if (!ctx.around.length) return [] // nothing near: no "other" is possible, count it as a miss
  const targetFell = rng() < ch.failTarget
  const draw = () => {
    const out = []
    for (const item of ctx.around) {
      const p = predict(pinModel, failPinStart(item, ctx, targetFell, ch.start), failPinInputs(item.rel, targetFell))
      if (rng() < p) out.push(item.n)
    }
    return out
  }
  let hit = draw()
  for (let tries = 0; !hit.length && tries < 20; tries++) hit = draw()
  if (!hit.length) {
    // the likeliest pin: in the fall's way if n fell, the closest one if not
    let best = ctx.around[0]
    for (const item of ctx.around) {
      if (targetFell ? item.rel.prior > best.rel.prior : item.centre < best.centre) best = item
    }
    hit = [best.n]
  }
  const fallen = targetFell ? [n, ...hit] : [...hit]
  // the pins near n were knocked by n when it fell, otherwise by the stick
  if (targetFell) for (const h of hit) src[h] = n
  spreadFall(s, fallen, [...hit], L?.spread(type), rng, src)
  return fallen
}

// a k本狙い, by the physics: the stick meets the front pin and the fall spreads,
// or it misses and may hit a pin near the front pin
function groupFall(s, ch, type, skill, rng, src) {
  const L = skill.learned
  const front = ch.g.front
  src.fill(0)
  if (rng() < ch.reach) {
    const fallen = [front]
    spreadFall(s, fallen, [front], L?.spread(type), rng, src)
    return fallen
  }
  const ctx = contextOf(s, front)
  const pinModel = L?.failPin(type)
  const hit = []
  for (const item of ctx.around) {
    if (rng() < predict(pinModel, failPinStart(item, ctx, false), failPinInputs(item.rel, false))) hit.push(item.n)
  }
  const fallen = [...hit]
  spreadFall(s, fallen, [...hit], L?.spread(type), rng, src)
  return fallen
}

// a k本狙い with its outcome drawn: draw the physics until it matches
function multiFall(s, ch, cls, type, skill, rng, src) {
  const k = ch.g.k
  for (let tries = 0; tries < REDRAWS; tries++) {
    const f = groupFall(s, ch, type, skill, rng, src)
    if (cls === 'success' ? f.length === k : f.length > 0 && f.length !== k) return f
  }
  src.fill(0)
  return cls === 'success' ? [...ch.g.pins] : [ch.g.front]
}

// Where the fallen pins land: each moves in the direction it was pushed — the
// throw for a pin the stick hit; for a pin knocked by another, between that
// pin's direction and the line from it — by a move drawn from the records of
// this throw type (lib/flight.js), or from the stand-in when there are few.
// A pin is stood up where it lands, but never on top of another one.
const CHAIN_DIR = 0.4 // share of the line from the knocking pin in a knocked pin's direction
const CHAIN_MOVE = 0.7 // stand-in: a knocked pin travels less than one the stick hit
function placeFallen(s, fallen, src, ux, uy, type, skill, rng) {
  const { xs, ys } = s
  const ox = xs.slice()
  const oy = ys.slice()
  const dx = new Float64Array(13)
  const dy = new Float64Array(13)
  const mv = skill.move(type)
  for (const j of fallen) {
    const i = src[j]
    let vx = ux
    let vy = uy
    if (i) {
      const lx = ox[j] - ox[i]
      const ly = oy[j] - oy[i]
      const l = Math.hypot(lx, ly) || 1
      vx = (1 - CHAIN_DIR) * dx[i] + (CHAIN_DIR * lx) / l
      vy = (1 - CHAIN_DIR) * dy[i] + (CHAIN_DIR * ly) / l
      const v = Math.hypot(vx, vy) || 1
      vx /= v
      vy /= v
    }
    dx[j] = vx
    dy[j] = vy
    const drawn = skill.flights?.sample(type, i ? 'chain' : 'hit', rng)
    let along
    let lat
    if (drawn) [along, lat] = drawn
    else {
      along = Math.max(0.03, mv.along + gauss(rng) * mv.alongSd) * (i ? CHAIN_MOVE : 1)
      lat = gauss(rng) * mv.lateralSd
    }
    const p = clampToCourt({ x: ox[j] + along * vx + lat * vy, y: oy[j] + along * vy - lat * vx })
    xs[j] = p.x
    ys[j] = p.y
  }
  // stood up where it landed, but not on another pin: slide it out to one pin's width
  for (let pass = 0; pass < 2; pass++) {
    for (const j of fallen) {
      for (let k = 1; k <= 12; k++) {
        if (k === j) continue
        const ex = xs[j] - xs[k]
        const ey = ys[j] - ys[k]
        const d = Math.hypot(ex, ey)
        if (d >= PIN_SPACING) continue
        const [px, py] = d > 1e-6 ? [ex / d, ey / d] : [dx[j] || 0, dy[j] || 1]
        xs[j] = xs[k] + px * PIN_SPACING
        ys[j] = ys[k] + py * PIN_SPACING
      }
    }
  }
}

// ----- simulation state -----
export function makeState(game, field) {
  const xs = new Float64Array(13)
  const ys = new Float64Array(13)
  for (const p of field) {
    xs[p.n] = p.x
    ys[p.n] = p.y
  }
  return {
    xs,
    ys,
    scores: game.teams.map((t) => t.currentGameScore),
    misses: game.teams.map((t) => t.missCount),
    out: game.teams.map((t) => !!t.isEliminated),
  }
}

export function cloneState(s) {
  return {
    xs: s.xs.slice(),
    ys: s.ys.slice(),
    scores: s.scores.slice(),
    misses: s.misses.slice(),
    out: s.out.slice(),
    cache: s.cache, // shared until pins move (replaced, never changed in place, when they do)
  }
}

export function activeCount(s) {
  return s.out.reduce((n, o) => n + (o ? 0 : 1), 0)
}

export function nextTeam(s, t) {
  const n = s.out.length
  for (let i = 1; i <= n; i++) {
    const c = (t + i) % n
    if (!s.out[c]) return c
  }
  return t
}

/**
 * One throw in the simulation. Mutates the state.
 * Returns { gain, fallen, won } (won = this throw ended the game for team t).
 */
export function throwOnce(s, t, action, skill, rng) {
  const { xs, ys } = s
  const fallen = []
  const src = new Int8Array(13) // which pin knocked each fallen pin (0 = the stick)
  let n = action.pins[0]
  const mch = action.kind === 'multi' ? multiChances(s, action.pins, action.type, skill, action.draws) : null
  if (action.kind === 'pack') {
    // play-outs only: at the front of a pack, whatever the physics brings down
    const ch = { g: { front: n }, reach: reachStart(s, n, action.type, skill) }
    fallen.push(...groupFall(s, ch, action.type, skill, rng, src))
  } else if (mch) {
    n = mch.g.front
    const u = rng()
    if (u < mch.clean) fallen.push(...multiFall(s, mch, 'success', action.type, skill, rng, src))
    else if (u >= mch.clean + mch.zero) fallen.push(...multiFall(s, mch, 'other', action.type, skill, rng, src))
  } else {
    const ch = singleChances(s, n, action.type, skill)
    const u = rng()
    if (u < ch.clean) fallen.push(n) // success: only the aimed pin
    else if (u >= ch.clean + ch.zero) fallen.push(...otherSingle(s, n, action.type, skill, ch, rng, src))
  }
  const [ux, uy] = direction(xs[n], ys[n])

  // the fallen pins fly and are stood up where they land
  if (fallen.length) {
    const ox = xs.slice()
    const oy = ys.slice()
    placeFallen(s, fallen, src, ux, uy, action.type, skill, rng)
    refreshCache(s, fallen, ox, oy)
  }

  const gain = fallen.length === 1 ? fallen[0] : fallen.length
  let won = false
  if (gain === 0) {
    s.misses[t] += 1
    if (s.misses[t] >= 3) {
      s.out[t] = true
      s.scores[t] = 0
    }
  } else {
    s.misses[t] = 0
    let v = s.scores[t] + gain
    if (v > TARGET) v = 25
    s.scores[t] = v
    if (v === TARGET) won = true
  }
  return { gain, fallen, won }
}

/** The chance this thrower finishes now, with the pin of the missing points alone. */
export function finishChance(s, t, skill) {
  const need = TARGET - s.scores[t]
  if (need < 1 || need > 12) return 0
  return singleChances(s, need, greedyType(skill), skill).clean
}

export function seedOf(game, field) {
  let h = 2166136261
  const add = (v) => {
    h ^= Math.round(v * 100) & 0xffff
    h = Math.imul(h, 16777619)
  }
  for (const t of game.teams) {
    add(t.currentGameScore)
    add(t.missCount)
    add(t.turnHistory.length)
  }
  add(game.currentTeamIndex)
  for (const p of field) {
    add(p.x)
    add(p.y)
  }
  return h >>> 0
}

// The throw types tried on every pin: the player's two most used (other than
// ガシャ and the 飛ばし), plus both 飛ばし — 低弾道 and 高弾道. Until two of their own
// are known 横投げ fills in: with only a few records (say one 飛ばし) nothing but
// 飛ばし would be left. Once enough throws are recorded (`usage` = everyone's
// counts), a type under 1 % of them is dropped.
export function candidateTypes(skill, usage = null) {
  const own = [skill.preferredType, ...(skill.usedTypes ?? [])].filter((t) => t && t !== GASHA && !isFly(t))
  const list = [...new Set([...own, '横投げ'])].slice(0, 2).concat([LOW_FLY, HIGH_FLY])
  if (!usage || usage.total < MIN_TOTAL_FOR_SHARE) return list
  return list.filter((t) => (usage.counts.get(t) ?? 0) / usage.total >= MIN_TYPE_SHARE)
}

/**
 * Groups worth a k本狙い: from every pin, add the pin closest to the group so far
 * (edge to edge, within the reach of a falling pin) one at a time; every size
 * from 2 to MAX_GROUP is a group. [[pins sorted], ...] without repeats.
 */
export function pinGroups(field, maxK = MAX_GROUP) {
  const out = new Map()
  for (const p of field) {
    const G = [p]
    while (G.length < maxK) {
      let best = null
      let bestGap = Infinity
      for (const q of field) {
        if (G.includes(q)) continue
        for (const g of G) {
          const gap = Math.hypot(q.x - g.x, q.y - g.y) - PIN_SPACING
          if (gap < bestGap) {
            bestGap = gap
            best = q
          }
        }
      }
      if (!best || bestGap > FALL_REACH) break
      G.push(best)
      const pins = G.map((g) => g.n).sort((a, b) => a - b)
      out.set(pins.join(','), pins)
    }
  }
  return [...out.values()]
}

/**
 * A k本狙い for "exactly k pins from this pack" (lib/lookahead.js): the front pin
 * and the pins closest to the group so far, up to k.
 */
export function packGroup(s, action) {
  const G = [action.pins[0]]
  while (G.length < action.k) {
    let best = 0
    let bestD = Infinity
    for (let n = 1; n <= 12; n++) {
      if (G.includes(n)) continue
      for (const g of G) {
        const d = Math.hypot(s.xs[n] - s.xs[g], s.ys[n] - s.ys[g])
        if (d < bestD) {
          bestD = d
          best = n
        }
      }
    }
    G.push(best)
  }
  return { kind: 'multi', pins: G.sort((a, b) => a - b), type: action.type, draws: PACK_DRAWS }
}

/**
 * Candidate throws for the current player, for each candidate type:
 *   1本狙い at every pin, and k本狙い at the groups (pinGroups) with the
 *   player's usual types (the 飛ばし send pins away, not into each other) —
 *   only k that does not go over 50 (`need` = points still needed).
 * A 低弾道飛ばし is left out when every lane to the pin is blocked (see
 * canLowFly); a 高弾道飛ばし needs no lane.
 */
export function candidateActions(field, skill, usage = null, need = TARGET) {
  const list = []
  const groups = pinGroups(field).filter((g) => g.length <= need)
  for (const type of candidateTypes(skill, usage)) {
    for (let n = 1; n <= 12; n++) {
      if (type === LOW_FLY && !canLowFly(field, n)) continue
      list.push({ kind: 'single', pins: [n], type })
    }
    if (isFly(type)) continue
    for (const pins of groups) list.push({ kind: 'multi', pins, type })
  }
  return list
}

// keep the likeliest groups for each k and type (by P(exactly k)), so the
// look-ahead is spent on the groups that have a chance
export function pruneGroups(actions, base, skill) {
  const best = new Map()
  const out = []
  for (const a of actions) {
    if (a.kind !== 'multi') {
      out.push(a)
      continue
    }
    const ch = multiChances(base, a.pins, a.type, skill)
    if (!ch) continue
    const key = a.type + '|' + a.pins.length
    if (!best.has(key)) best.set(key, [])
    best.get(key).push({ a, p: ch.clean })
  }
  for (const list of best.values()) {
    list.sort((x, y) => y.p - x.p)
    for (const { a } of list.slice(0, GROUPS_PER_K)) out.push(a)
  }
  return out
}

/**
 * The best `k` different targets (a pin, or a group of pins), one candidate
 * each. Within a target, a type the player uses more wins when it is within
 * `tol` of the best — smaller gaps are noise (every candidate is played with
 * the same random numbers, so gaps this small rarely mean anything).
 */
export function distinctTargets(results, k = 3, tol = 0.03) {
  const groups = new Map()
  for (const r of results) {
    const key = r.action.pins.join(',')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const picks = []
  for (const list of groups.values()) {
    const best = Math.max(...list.map((r) => r.winProb))
    const near = list.filter((r) => r.winProb >= best - tol)
    near.sort((a, b) => a.typeRank - b.typeRank || b.winProb - a.winProb)
    picks.push(near[0])
  }
  // throws the search tried enough first (a rough value is not comparable)
  return picks.sort((a, b) => (b.searched ?? true) - (a.searched ?? true) || b.winProb - a.winProb).slice(0, k)
}

/**
 * What the throw itself does, in one line — success / anything else / nothing:
 * "12だけ31%・それ以外61%・0点8%" or "ちょうど3本40%・それ以外52%・0点8%".
 */
export function outcomeText(r) {
  const o = r.outcome
  if (!o) return ''
  const a = r.action
  const head = a.kind === 'multi' ? `ちょうど${a.pins.length}本` : `${a.pins[0]}だけ`
  return `${head}${pct(o.success)}%・それ以外${pct(o.other)}%・0点${pct(o.zero)}%`
}

/** One short line saying why a candidate is good (or risky), then what the throw does. */
export function reasonFor(r, myScore, danger = false) {
  const a = r.action
  const n = a.pins[0]
  const after = myScore + n
  const what = outcomeText(r)
  // text: with the probabilities; plain: the same reason without any number of
  // percent (shown while the model has too little data)
  const lead = (kind, text, plain = text) => ({ kind, text: what ? `${text}。${what}` : text, plain })
  if (a.kind === 'multi') {
    if (myScore + a.pins.length === TARGET) return lead('上がり', `${a.pins.length}本で50点`)
    return { kind: '複数', text: what, plain: `${a.pins.length}本をまとめて倒す` }
  }
  if (after === TARGET) return lead('上がり', 'これで50点')
  if (after > TARGET && !r.crowded) return lead('超過', `${after}点で25点に戻る危険`)
  if (r.hasOpp && r.oppBefore - r.oppAfter >= 0.08) {
    return lead('飛ばし', `相手の上がり目 ${pct(r.oppBefore)}%→${pct(r.oppAfter)}%`, '相手の上がりピンを遠ざける')
  }
  if (danger) return lead('安全策', '失投2回')
  const rest = TARGET - after
  if (rest <= 12 && !r.crowded) return lead('準備', `+${n}点で残り${rest}点`)
  return { kind: r.crowded ? '崩し' : '加点', text: what, plain: r.crowded ? '周りも倒して点を取る' : `+${n}点` }
}

/** Label for a candidate's target: "9番" or "3・4・10". */
export function aimLabel(pins) {
  return pins.length === 1 ? `${pins[0]}番` : pins.join('・')
}

/**
 * Label for a candidate: 「9番単狙い」 (1本狙い) or 「3本狙い（2・3・5）」 (k本狙い).
 * A 1本狙い that wins mostly by knocking several pins is not a candidate at all
 * (lib/mcts.js): a throw meant for several pins is suggested as a k本狙い.
 */
export function actionLabel(action) {
  if (action.kind === 'multi') return `${action.pins.length}本狙い（${action.pins.join('・')}）`
  return `${action.pins[0]}番単狙い`
}
