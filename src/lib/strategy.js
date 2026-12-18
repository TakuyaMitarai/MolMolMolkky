// Strategy recommendation for the demo — a simplified version of level L3 in
// the requirements: for every candidate throw, play the game forward many
// times (Monte Carlo) and count how often the current team wins this game
// (50 exactly, or last team standing; the running total does not count).
//
//   - the candidate is the first throw; after it every thrower (us included)
//     follows a simple greedy rule
//   - the look-ahead stops after our own 3rd throw (opponents' turns in between
//     are played); unfinished games are scored by a heuristic
//   - all geometry uses ground coordinates with the throwing position at (0, 0)
//   - every candidate is played with the same random numbers (from a fixed
//     seed per game state), so differences between candidates are not noise
//
// One throw (methodology: §8 of the requirements; stand-in values until the
// learned models exist):
//   一品狙い at pin n   1 = P(only n falls) + P(the failures)
//     reach            P(n falls at all) = the player's success rate at that
//                      distance ÷ (1 − how crowded their targets usually were);
//                      it does not depend on this field, so a crowded pin can
//                      still be missed
//     P(only n falls)  reach × (1 − chance that others fall with n here)
//     failures         n falls and takes others with it (spreading), or n stays
//                      up: a near miss knocks a pin close by, or nothing falls
//   複数ピン at pin n   reach n (not a 0) → n falls and the fall spreads
//
// Pure functions: no Vue, no store.

import { clampToCourt, canLowFly, PIN_SPACING } from './field.js'
import { GASHA, LOW_FLY, HIGH_FLY, isFly } from './throwTypes.js'
import { FALL_REACH } from './physics.js'
import {
  predict,
  targetContext,
  startValues,
  failPinStart,
  failPinInputs,
  pinInputs,
  relation,
  direction,
  GATE,
} from './learning.js'

const TARGET = 50
const OWN_THROWS = 3
const MAX_THROWS = 40
const FAR_LEARN = GATE + PIN_SPACING // quick box test before the exact gap
const MIN_TOTAL_FOR_SHARE = 300 // throws recorded before rare types are dropped
const MIN_TYPE_SHARE = 0.01 // a type under 1 % of all throws is not suggested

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

/** P(pin n falls at all), stand-in: the player's success rate over how crowded their targets usually were. */
function reachStart(s, n, type, skill) {
  const p = skill.hitRate(type, Math.hypot(s.xs[n], s.ys[n]))
  return Math.min(MAX_REACH, p / (1 - (skill.crowdBase ?? 0.15)))
}

// the field as [{ n, x, y }] and each target's surroundings, cached until pins move
function fieldOf(s) {
  if (!s.cache) s.cache = { field: null, ctx: new Array(13), ch: new Map() }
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

/**
 * A 一品狙い at pin n by this thrower: { clean, failTarget, zero, collateral, ctx }.
 *   clean       P(only n falls) — the success model
 *   failTarget  P(n fell too | it failed) — the failure breakdown
 *   zero        P(nothing falls)
 *   collateral  physics: chance others fall when n falls (for the labels)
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
  const start = startValues(ctx, reachStart(s, n, type, skill))
  const clean = predict(L?.success(type), start.success, ctx.successX)
  const failTarget = predict(L?.failTarget(type), start.failTarget, ctx.failTargetX)
  row[n] = { clean, failTarget, zero: null, collateral: ctx.collateral, ctx }
  return row[n]
}

/** P(nothing falls) for a 一品狙い at n: it failed, n stayed up, and no other pin was hit. */
function zeroChance(ch, type, skill) {
  if (ch.zero == null) {
    const pinModel = skill.learned?.failPin(type)
    let keep = 1
    for (const item of ch.ctx.around) keep *= 1 - predict(pinModel, failPinStart(item, ch.ctx, false), failPinInputs(item.rel, false))
    ch.zero = (1 - ch.clean) * (1 - ch.failTarget) * keep
  }
  return ch.zero
}

/** P(only pin n falls) for a 一品狙い — what the horizon estimate uses. */
function cleanChance(s, n, type, skill) {
  return singleChances(s, n, type, skill).clean
}

// Let the fall spread from the pins in `queue`: each fallen pin tips toward the
// throw and may knock the standing pins near it (the spread model).
function spreadFall(s, fallen, queue, model, rng) {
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
      }
    }
  }
}

// a failed 一品狙い: did n fall, and which pins around it fell first-hand?
function failedSingle(s, n, type, skill, ch, rng) {
  const L = skill.learned
  const pinModel = L?.failPin(type)
  const { ctx } = ch
  const targetFell = rng() < ch.failTarget
  const draw = () => {
    const out = []
    for (const item of ctx.around) {
      const p = predict(pinModel, failPinStart(item, ctx, targetFell), failPinInputs(item.rel, targetFell))
      if (rng() < p) out.push(item.n)
    }
    return out
  }
  let hit = draw()
  // it failed, so if n fell something else fell too
  for (let tries = 0; targetFell && !hit.length && tries < 20; tries++) hit = draw()
  if (targetFell && !hit.length) {
    if (!ctx.around.length) return [] // nothing near: count it as a miss
    let best = ctx.around[0]
    for (const item of ctx.around) if (item.rel.prior > best.rel.prior) best = item
    hit = [best.n]
  }
  const fallen = targetFell ? [n, ...hit] : [...hit]
  spreadFall(s, fallen, [...hit], L?.spread(type), rng)
  return fallen
}

// ----- simulation state -----
function makeState(game, field) {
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

function cloneState(s) {
  return {
    xs: s.xs.slice(),
    ys: s.ys.slice(),
    scores: s.scores.slice(),
    misses: s.misses.slice(),
    out: s.out.slice(),
    cache: s.cache, // shared until pins move (replaced, never changed in place, when they do)
  }
}

function activeCount(s) {
  return s.out.reduce((n, o) => n + (o ? 0 : 1), 0)
}

function nextTeam(s, t) {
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
  const n = action.pins[0]
  const [ux, uy] = direction(xs[n], ys[n])
  const ch = singleChances(s, n, action.type, skill)

  if (action.kind === 'multi') {
    // aim to knock several: reach n (anything but a 0), then the fall spreads
    if (rng() >= zeroChance(ch, action.type, skill)) {
      fallen.push(n)
      spreadFall(s, fallen, [n], skill.learned?.spread(action.type), rng)
    }
  } else if (rng() < ch.clean) {
    fallen.push(n) // success: only the aimed pin
  } else {
    fallen.push(...failedSingle(s, n, action.type, skill, ch, rng))
  }

  // fallen pins travel along the throw and are stood up where they land
  if (fallen.length) s.cache = null
  const mv = skill.move(action.type)
  for (const n of fallen) {
    const along = Math.max(0.03, mv.along + gauss(rng) * mv.alongSd)
    const lat = gauss(rng) * mv.lateralSd
    const p = clampToCourt({ x: xs[n] + along * ux + lat * uy, y: ys[n] + along * uy - lat * ux })
    xs[n] = p.x
    ys[n] = p.y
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

// The type a simulated thrower uses. A low 飛ばし needs a clear lane, which is
// too costly to check on every simulated throw, so its fans fall back to their
// next most used type.
function greedyType(skill) {
  if (skill.preferredType !== LOW_FLY) return skill.preferredType
  return (skill.usedTypes ?? []).find((t) => t !== LOW_FLY && t !== GASHA) ?? '横投げ'
}

/** The simple rule every simulated thrower follows after the candidate throw. */
export function greedyAction(s, t, skill) {
  const need = TARGET - s.scores[t]
  const type = greedyType(skill)
  const danger = s.misses[t] >= 2
  let best = 1
  let bestV = -Infinity
  for (let n = 1; n <= 12; n++) {
    // a simple rule: how likely the pin is reached (the throw itself then uses the full models)
    const p = reachStart(s, n, type, skill)
    let v
    if (n === need) v = 60 * p
    else if (n > need) v = -4 * p
    else {
      v = p * n
      if (need - n <= 12) v += 2.5 * p
    }
    if (danger) v -= (1 - p) * 20
    if (v > bestV) {
      bestV = v
      best = n
    }
  }
  return { kind: 'single', pins: [best], type }
}

function finishChance(s, t, skill) {
  const need = TARGET - s.scores[t]
  if (need < 1 || need > 12) return 0
  return cleanChance(s, need, greedyType(skill), skill)
}

// Unfinished at the horizon: share out the win by score, a ready finish and misses.
function heuristic(s, me, next, skillOf) {
  let total = 0
  let mine = 0
  for (let i = 0; i < s.out.length; i++) {
    if (s.out[i]) continue
    const pf = finishChance(s, i, skillOf(i))
    let v = 0.08 + 0.5 * (s.scores[i] / TARGET) ** 2 + 0.9 * pf * (i === next ? 1 : 0.8) - 0.12 * s.misses[i]
    v = Math.max(0.02, v)
    total += v
    if (i === me) mine = v
  }
  return total ? mine / total : 0
}

function seedOf(game, field) {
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
// ガシャ and the 飛ばし), plus both 飛ばし — 低弾道 and 高弾道. Once enough throws
// are recorded (`usage` = everyone's counts), a type under 1 % of them is dropped.
export function candidateTypes(skill, usage = null) {
  const types = [skill.preferredType, ...(skill.usedTypes ?? [])].filter((t) => t && t !== GASHA && !isFly(t))
  const list = [...new Set(types)].slice(0, 2).concat([LOW_FLY, HIGH_FLY])
  if (!usage || usage.total < MIN_TOTAL_FOR_SHARE) return list
  return list.filter((t) => (usage.counts.get(t) ?? 0) / usage.total >= MIN_TYPE_SHARE)
}

/** Pins with another pin within the reach of a falling pin: where a 複数ピン throw makes sense. */
export function multiPins(field) {
  return field
    .filter((p) => field.some((q) => q.n !== p.n && Math.hypot(q.x - p.x, q.y - p.y) - PIN_SPACING < FALL_REACH))
    .map((p) => p.n)
}

/**
 * Candidate throws for the current player, for each candidate type:
 *   一品狙い at every pin, and 複数ピン at every pin with another within reach.
 * A 低弾道飛ばし is left out when every lane to the pin is blocked (see
 * canLowFly); a 高弾道飛ばし needs no lane.
 */
export function candidateActions(field, skill, usage = null) {
  const list = []
  const multi = new Set(multiPins(field))
  for (const type of candidateTypes(skill, usage)) {
    for (let n = 1; n <= 12; n++) {
      if (type === LOW_FLY && !canLowFly(field, n)) continue
      list.push({ kind: 'single', pins: [n], type })
      // 複数ピン with the player's usual throws (the 飛ばし send pins away, not into each other)
      if (multi.has(n) && !isFly(type)) list.push({ kind: 'multi', pins: [n], type })
    }
  }
  return list
}

/**
 * Rank candidate throws by win probability.
 * `skillOf(teamIndex, k)` → skill model of the k-th upcoming thrower of that team
 * (k = 0 is whoever throws next for the team).
 * Returns [{ action, winProb, pHit, expCount, finishNow, oppBefore, oppAfter, reason }] best first.
 */
export function recommend({ game, field, skillOf, trials = 200, seed, usage = null }) {
  if (!game || game.isFinished || !field?.length) return []
  const cur = game.currentTeamIndex
  const base = makeState(game, field)
  if (base.out[cur]) return []
  const seed0 = seed ?? seedOf(game, field)
  const mySkill = skillOf(cur, 0)
  const opp = nextTeam(base, cur)
  const hasOpp = opp !== cur
  const oppBefore = hasOpp ? finishChance(base, opp, skillOf(opp, 0)) : 0

  const results = []
  const typeOrder = candidateTypes(mySkill, usage)
  for (const action of candidateActions(field, mySkill, usage)) {
    let wins = 0
    let finishNow = 0
    let oppFinish = 0
    let gainSum = 0
    let countSum = 0
    // what the candidate throw itself does: only the aimed pin / it and others / other pins only / nothing
    const tally = { only: 0, multi: 0, other: 0, zero: 0, multiPins: 0 }
    for (let i = 0; i < trials; i++) {
      // run i gets the same random numbers for every candidate
      const rng = mulberry32((seed0 + Math.imul(i + 1, 0x9e3779b1)) >>> 0)
      const s = cloneState(base)
      const thrown = new Array(s.out.length).fill(0)
      const skillFor = (team) => skillOf(team, thrown[team])
      const first = throwOnce(s, cur, action, mySkill, rng)
      thrown[cur] = 1
      gainSum += first.gain
      countSum += first.fallen.length
      const f = first.fallen
      const aimed = action.pins[0]
      if (!f.length) tally.zero += 1
      else if (f.length === 1 && f[0] === aimed) tally.only += 1
      else if (f.includes(aimed)) {
        tally.multi += 1
        tally.multiPins += f.length
      } else tally.other += 1
      if (first.won) {
        wins += 1
        finishNow += 1
        continue
      }
      let own = 1
      let firstOpp = true
      let t = nextTeam(s, cur)
      let result = null
      for (let k = 0; k < MAX_THROWS; k++) {
        if (activeCount(s) <= 1) {
          result = s.out[cur] ? 0 : 1
          break
        }
        if (own >= OWN_THROWS && t === cur) break
        const sk = skillFor(t)
        const res = throwOnce(s, t, greedyAction(s, t, sk), sk, rng)
        thrown[t] += 1
        if (t !== cur && firstOpp) {
          if (res.won) oppFinish += 1
          firstOpp = false
        }
        if (res.won) {
          result = t === cur ? 1 : 0
          break
        }
        if (t === cur) own += 1
        t = nextTeam(s, t)
      }
      if (result === null) {
        if (activeCount(s) <= 1) result = s.out[cur] ? 0 : 1
        else result = heuristic(s, cur, t, skillFor)
      }
      wins += result
    }

    const n = action.pins[0]
    const ch = singleChances(base, n, action.type, mySkill)
    const multiShare = (tally.multi + tally.other) / trials
    results.push({
      action,
      distance: Math.round(Math.hypot(base.xs[n], base.ys[n]) * 10) / 10,
      winProb: wins / trials,
      pHit: ch.clean, // P(only the aimed pin falls)
      collateral: ch.collateral,
      outcome: {
        only: tally.only / trials,
        multi: tally.multi / trials,
        other: tally.other / trials,
        zero: tally.zero / trials,
        multiPins: tally.multi ? tally.multiPins / tally.multi : 0,
      },
      expCount: countSum / trials,
      avgGain: gainSum / trials,
      crowded: action.kind === 'single' && multiShare >= 0.3,
      finishNow: finishNow / trials,
      oppBefore,
      oppAfter: hasOpp ? oppFinish / trials : 0,
      hasOpp,
      // 0 = the player's most used type; the 飛ばし come after their usual throws
      typeRank: typeOrder.indexOf(action.type),
    })
  }

  results.sort((a, b) => b.winProb - a.winProb)
  const myScore = base.scores[cur]
  const danger = base.misses[cur] >= 2
  for (const r of results) r.reason = reasonFor(r, myScore, danger)
  const top = results[0]?.winProb ?? 0
  for (const r of results) r.close = top - r.winProb <= 0.02
  return results
}

/**
 * The best `k` different pins, one candidate each (一品狙い and 複数ピン at the
 * same pin are the same throw at it). Within a pin, a type the player uses
 * more wins when it is within `tol` of the best — smaller gaps
 * are noise (every candidate is played with the same random numbers, so gaps
 * this small rarely mean anything).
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
    // name the throw by what it usually does: 一品狙い when the pin mostly falls alone
    const fits = (r) => (r.outcome ? (r.action.kind === 'single') === (r.outcome.only >= r.outcome.multi + r.outcome.other) : true)
    near.sort((a, b) => fits(b) - fits(a) || a.typeRank - b.typeRank || b.winProb - a.winProb)
    picks.push(near[0])
  }
  return picks.sort((a, b) => b.winProb - a.winProb).slice(0, k)
}

/**
 * What the throw itself does, in one line: how often only the aimed pin falls
 * (its number in points), several fall, and nothing falls.
 */
export function outcomeText(r) {
  const n = r.action.pins[0]
  const o = r.outcome
  if (!o) return ''
  const several = o.multi + o.other
  const one = (v) => Math.round(v * 10) / 10
  const parts = [`${n}だけ${pct(o.only)}%`]
  if (several >= 0.01) parts.push(`複数${pct(several)}%${o.multiPins ? `（平均${one(o.multiPins)}本）` : ''}`)
  parts.push(`0点${pct(o.zero)}%`)
  return parts.join('・')
}

/** One short line saying why a candidate is good (or risky), then what the throw does. */
export function reasonFor(r, myScore, danger = false) {
  const a = r.action
  const n = a.pins[0]
  const after = myScore + n
  const what = outcomeText(r)
  const lead = (kind, text) => ({ kind, text: what ? `${text}。${what}` : text })
  if (a.kind === 'multi') return { kind: '複数', text: what }
  if (after === TARGET) return lead('上がり', 'これで50点')
  if (after > TARGET && !r.crowded) return lead('超過', `${after}点で25点に戻る危険`)
  if (r.hasOpp && r.oppBefore - r.oppAfter >= 0.08) {
    return lead('飛ばし', `相手の上がり目 ${pct(r.oppBefore)}%→${pct(r.oppAfter)}%`)
  }
  if (danger) return lead('安全策', '失投2回')
  const rest = TARGET - after
  if (rest <= 12 && !r.crowded) return lead('準備', `+${n}点で残り${rest}点`)
  return { kind: r.crowded ? '崩し' : '加点', text: what }
}

/** Label for a candidate's target: "9番" or "3・4・10". */
export function aimLabel(pins) {
  return pins.length === 1 ? `${pins[0]}番` : pins.join('・')
}

/** Label for a candidate: "9番" (一品狙い) or "9番から複数" (複数ピン). */
export function actionLabel(action) {
  return action.kind === 'multi' ? `${aimLabel(action.pins)}から複数` : aimLabel(action.pins)
}
