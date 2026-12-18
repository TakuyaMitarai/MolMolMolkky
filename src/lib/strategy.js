// Strategy recommendation for the demo — a simplified version of level L3 in
// the requirements: for every candidate throw, play the game forward many
// times (Monte Carlo) and count how often the current team wins.
//
//   - the candidate is the first throw; after it every thrower (us included)
//     follows a simple greedy rule
//   - the look-ahead stops after our own 3rd throw (opponents' turns in between
//     are played); unfinished games are scored by a heuristic
//   - all geometry uses ground coordinates with the throwing position at (0, 0)
//   - a fixed seed per game state keeps the numbers stable between redraws
//
// Pure functions: no Vue, no store.

import { PIN_SPACING, clusters, centroid, clampToCourt, canLowFly } from './field.js'
import { GASHA, LOW_FLY, HIGH_FLY, isFly } from './throwTypes.js'

const TARGET = 50
const OWN_THROWS = 3
const MAX_THROWS = 40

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

/** Chance that a neighbour at `gap` metres (edge to edge) falls with the target. */
export function collateral(gap) {
  if (gap <= 0.02) return 0.45
  if (gap >= 0.3) return 0
  return 0.45 * (1 - (gap - 0.02) / 0.28)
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
  let tx
  let ty

  if (action.kind === 'single') {
    const n = action.pins[0]
    tx = xs[n]
    ty = ys[n]
    const p = skill.hitRate(action.type, Math.hypot(tx, ty))
    if (rng() < p) {
      fallen.push(n)
      for (let m = 1; m <= 12; m++) {
        if (m === n) continue
        const gap = Math.hypot(xs[m] - tx, ys[m] - ty) - PIN_SPACING
        if (gap < 0.3 && rng() < collateral(gap)) fallen.push(m)
      }
    } else if (rng() > 0.55) {
      // a near miss can still knock over one pin close to the target
      const near = []
      for (let m = 1; m <= 12; m++) {
        if (m !== n && Math.hypot(xs[m] - tx, ys[m] - ty) < 0.6) near.push(m)
      }
      if (near.length) fallen.push(near[Math.floor(rng() * near.length)])
    }
  } else {
    // group throw (ガシャ): about gashaMean pins, nearest the centre first
    const pts = action.pins.map((n) => ({ n, x: xs[n], y: ys[n] }))
    const c = centroid(pts)
    tx = c.x
    ty = c.y
    const k = clamp(Math.round(skill.gashaMean + gauss(rng) * 1.5), 0, pts.length)
    pts.sort((a, b) => Math.hypot(a.x - tx, a.y - ty) + rng() * 0.05 - (Math.hypot(b.x - tx, b.y - ty) + rng() * 0.05))
    for (let i = 0; i < k; i++) fallen.push(pts[i].n)
  }

  // fallen pins travel along the throw and are stood up where they land
  const len = Math.hypot(tx, ty) || 1
  const ux = tx / len
  const uy = ty / len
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
    const p = skill.hitRate(type, Math.hypot(s.xs[n], s.ys[n]))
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
  return skill.hitRate(skill.preferredType, Math.hypot(s.xs[need], s.ys[need]))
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
// ガシャ and the 飛ばし), plus both 飛ばし — 低弾道 and 高弾道.
export function candidateTypes(skill) {
  const types = [skill.preferredType, ...(skill.usedTypes ?? [])].filter((t) => t && t !== GASHA && !isFly(t))
  return [...new Set(types)].slice(0, 2).concat([LOW_FLY, HIGH_FLY])
}

/**
 * Candidate throws for the current player: every pin alone (each candidate
 * type), plus each tight group as ガシャ. A 低弾道飛ばし is left out when every
 * lane to the pin is blocked (see canLowFly); a 高弾道飛ばし needs no lane.
 */
export function candidateActions(field, skill) {
  const list = []
  for (const type of candidateTypes(skill)) {
    for (let n = 1; n <= 12; n++) {
      if (type === LOW_FLY && !canLowFly(field, n)) continue
      list.push({ kind: 'single', pins: [n], type })
    }
  }
  for (const group of clusters(field)) list.push({ kind: 'cluster', pins: group, type: GASHA })
  return list
}

/**
 * Rank candidate throws by win probability.
 * `skillOf(teamIndex, k)` → skill model of the k-th upcoming thrower of that team
 * (k = 0 is whoever throws next for the team).
 * Returns [{ action, winProb, pHit, expCount, finishNow, oppBefore, oppAfter, reason }] best first.
 */
export function recommend({ game, field, skillOf, trials = 300, seed }) {
  if (!game || game.isFinished || !field?.length) return []
  const cur = game.currentTeamIndex
  const base = makeState(game, field)
  if (base.out[cur]) return []
  const rng = mulberry32(seed ?? seedOf(game, field))
  const mySkill = skillOf(cur, 0)
  const opp = nextTeam(base, cur)
  const hasOpp = opp !== cur
  const oppBefore = hasOpp ? finishChance(base, opp, skillOf(opp, 0)) : 0

  const results = []
  const typeOrder = candidateTypes(mySkill)
  for (const action of candidateActions(field, mySkill)) {
    let wins = 0
    let finishNow = 0
    let oppFinish = 0
    let gainSum = 0
    for (let i = 0; i < trials; i++) {
      const s = cloneState(base)
      const thrown = new Array(s.out.length).fill(0)
      const skillFor = (team) => skillOf(team, thrown[team])
      const first = throwOnce(s, cur, action, mySkill, rng)
      thrown[cur] = 1
      gainSum += first.gain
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

    const target = action.pins.map((n) => field.find((p) => p.n === n)).filter(Boolean)
    const c = centroid(target)
    const d = Math.hypot(c.x, c.y)
    const pHit = action.kind === 'single' ? mySkill.hitRate(action.type, d) : null
    // pins standing right next to a single target tend to fall with it
    const crowded =
      action.kind === 'single' &&
      field.some((p) => p.n !== action.pins[0] && Math.hypot(p.x - c.x, p.y - c.y) < PIN_SPACING + 0.08)
    results.push({
      action,
      distance: Math.round(d * 10) / 10,
      winProb: wins / trials,
      pHit,
      expCount: action.kind === 'cluster' ? Math.min(mySkill.gashaMean, action.pins.length) : null,
      avgGain: gainSum / trials,
      crowded,
      finishNow: finishNow / trials,
      oppBefore,
      oppAfter: hasOpp ? oppFinish / trials : 0,
      hasOpp,
      // 0 = the player's most used type; the 飛ばし come after their usual throws
      typeRank: action.kind === 'cluster' ? 0 : typeOrder.indexOf(action.type),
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
 * The best `k` different targets, one candidate each. Within a target, a type
 * the player uses more wins when it is within `tol` of the best — smaller gaps
 * are simulation noise (300 trials ≈ ±3 points).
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
  return picks.sort((a, b) => b.winProb - a.winProb).slice(0, k)
}

/** One short line saying why a candidate is good (or risky). */
export function reasonFor(r, myScore, danger = false) {
  const a = r.action
  if (a.kind === 'cluster') {
    return { kind: '崩し', text: `まとめて約${Math.round(r.expCount * 10) / 10}本を倒す` }
  }
  const n = a.pins[0]
  const after = myScore + n
  if (after === TARGET) return { kind: '上がり', text: `これで50点。成功率 ${pct(r.pHit)}%` }
  if (after > TARGET && !r.crowded) return { kind: '超過', text: `${after}点になり25点に戻る危険` }
  if (r.hasOpp && r.oppBefore - r.oppAfter >= 0.08) {
    return { kind: '飛ばし', text: `相手の上がり目 ${pct(r.oppBefore)}% → ${pct(r.oppAfter)}%` }
  }
  if (danger) return { kind: '安全策', text: `失投2回。成功率 ${pct(r.pHit)}% の手` }
  if (r.crowded) {
    return { kind: '崩し', text: `周りも一緒に倒れやすい。平均 +${Math.round(r.avgGain * 10) / 10}点` }
  }
  const rest = TARGET - after
  if (rest <= 12) return { kind: '準備', text: `+${n}点で残り${rest}点。次で上がれる形` }
  return { kind: '加点', text: `+${n}点。成功率 ${pct(r.pHit)}%` }
}

/** Label for a candidate's target: "9番" or "3・4・10". */
export function aimLabel(pins) {
  return pins.length === 1 ? `${pins[0]}番` : pins.join('・')
}
