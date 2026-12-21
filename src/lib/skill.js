// How good a player is, estimated from their throw records — the numbers the
// strategy simulation draws from. Few records are pulled toward a prior: the
// average of everyone ("平均プレイヤー"), and below that a built-in default.
//
//   reach      by throw type and distance: how often the stick reaches an
//              isolated pin. The sideways aim error grows with distance (an
//              angle a): σ(d) = a·d, and an isolated pin is reached when it is
//              within the stick's half-width + the pin's radius H (physics.js
//              stickOf), and 3 % of throws go wrong whatever the aim:
//              r(d) = 0.97 × (2Φ(H / (a·d)) − 1) — so a farther pin is always
//              reached a little less often, even by someone who never missed.
//              a is fitted to the player's 1本狙い of that type: each throw's
//              chance of "only the target" comes from the stick on the board it
//              was thrown at (physics.js stickOutcomes) — short throws usually
//              go at crowded pins, which are hard to take alone without being a
//              worse aim, so the fit must not read them as misses of a bad aim.
//              Pulled toward a prior: the player's main type (most used) toward
//              the average player's; every other type toward the player's main
//              type, scaled as the average player's two types compare. So a type
//              someone has never thrown rates like their usual throw.
//   miss rate  share of 0-point throws
//   movement   how far a fallen pin travels (along / across the throw), by type
//   gasha      how many pins a ガシャ throw knocks down on average
//
// Distances come from coordinates when a record has them, otherwise from the
// distance picked by hand in older versions — both are just `record.distance`.

import { GASHA, LOW_FLY, HIGH_FLY, isRated } from './throwTypes.js'
import { stickOf, stickGeometry, stickOutcomes, collateralOf, normCdf } from './physics.js'
import { modelsFor } from './learning.js'
import { buildFlights } from './flight.js'

const SHRINK_M = 10
const MOVE_K = 5
const MISS_DEFAULT = 0.12
// a record without the board it was thrown at: this share of reached throws
// is taken to end as more than the target
const CROWD_DEFAULT = 0.15
// the aim error (angle a, σ = a·d) when nothing is known: by how the stick
// meets the pins (physics.js stickOf) — about 96 % at 4 m and 75 % at 7 m for
// 横投げ, 94 % and 71 % for 縦投げ
const AIM_DEFAULT = { wide: 0.017, narrow: 0.0075, low: 0.02, high: 0.025 }
const AIM_PRIOR_SD = 0.3 // spread of the prior, in log a
const AIM_RATIO = [0.5, 2] // a type compared with the main one, as far as the prior goes
const AIM_GRID = Array.from({ length: 61 }, (_, i) => Math.exp(Math.log(0.002) + (i / 60) * Math.log(0.12 / 0.002)))
export const MAX_REACH = 0.97 // nobody reaches the pin every time: 3 % go wrong whatever the aim
const GASHA_DEFAULT_MEAN = 4
const DEFAULT_TYPE = '横投げ'

const MOVE_DEFAULT = { along: 0.9, alongSd: 0.5, lateralSd: 0.3 }
const TYPE_MOVE_DEFAULT = {
  [LOW_FLY]: { along: 1.6, alongSd: 0.7, lateralSd: 0.4 },
  [HIGH_FLY]: { along: 1.3, alongSd: 0.7, lateralSd: 0.45 },
  ふわ投げ: { along: 0.5, alongSd: 0.3, lateralSd: 0.2 },
  バック: { along: 0.8, alongSd: 0.5, lateralSd: 0.35 },
  ガシャ: { along: 0.7, alongSd: 0.5, lateralSd: 0.5 },
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
let skillIds = 0 // each skill model gets an id (the simulation caches per thrower)

/**
 * Whether the aimed pin fell, whatever else fell with it. Not used for the hit
 * rate (that is the success flag); kept for models that look at what happens
 * once the target is reached.
 */
export function targetFell(r) {
  if (Array.isArray(r.fallen) && Array.isArray(r.aim?.pins) && r.aim.pins.length) {
    return r.aim.pins.some((n) => r.fallen.includes(n))
  }
  return !!r.isSuccessful
}

/** Reach of an isolated pin at distance d with aim error a (σ = a·d) for a throw type. */
export function reachAt(type, d, a) {
  const H = stickOf(type).half + 0.0295
  const sigma = Math.max(1e-4, a * Math.max(0.5, d))
  return MAX_REACH * (2 * normCdf(H / sigma) - 1)
}

/** Built-in reach when nothing is known yet, by throw type and distance. */
export function defaultReach(type, d) {
  return reachAt(type, d, AIM_DEFAULT[stickOf(type).key])
}

// The board a 1本狙い was thrown at, as the fit needs it (cached per record).
const boards = new WeakMap()
function boardOf(r) {
  if (boards.has(r)) return boards.get(r)
  let b = null
  const n = r.aim?.pins?.length === 1 ? r.aim.pins[0] : null
  if (n != null && Array.isArray(r.fieldBefore) && r.fieldBefore.some((p) => p.n === n)) {
    const geo = stickGeometry(r.fieldBefore, n, r.throwTypeName)
    if (geo) b = { geo, collateral: collateralOf(r.fieldBefore, n) }
  }
  boards.set(r, b)
  return b
}

// log P(what happened) of a record — success or not — for each aim error on
// the grid: P(only the target) on its board (cached per record)
const tables = new WeakMap()
function logChances(r) {
  if (tables.has(r)) return tables.get(r)
  const b = boardOf(r)
  const t = new Float64Array(AIM_GRID.length)
  for (let i = 0; i < AIM_GRID.length; i++) {
    const reach = reachAt(r.throwTypeName, Number(r.distance), AIM_GRID[i])
    const p = clamp(b ? stickOutcomes(b.geo, reach, b.collateral).single[0] : reach * (1 - CROWD_DEFAULT), 1e-4, 1 - 1e-4)
    t[i] = r.isSuccessful ? Math.log(p) : Math.log(1 - p)
  }
  tables.set(r, t)
  return t
}

// The aim error a that best explains these throws, with a log-normal prior
// around a0: the most likely a on the log grid.
function fitAim(rs, a0) {
  const ll = AIM_GRID.map((a) => -0.5 * ((Math.log(a) - Math.log(a0)) / AIM_PRIOR_SD) ** 2)
  for (const r of rs) {
    const t = logChances(r)
    for (let i = 0; i < ll.length; i++) ll[i] += t[i]
  }
  let best = 0
  for (let i = 1; i < ll.length; i++) if (ll[i] > ll[best]) best = i
  return AIM_GRID[best]
}

// Throw types by how often they were used, most used first.
function typesByUse(records) {
  const counts = new Map()
  for (const r of records) counts.set(r.throwTypeName, (counts.get(r.throwTypeName) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
}

/**
 * Build a skill model. `prior` is another skill model (normally the average
 * player) that few records are shrunk toward; without one the defaults are used.
 */
export function buildSkill(records = [], prior = null) {
  const recs = records.filter((r) => r && r.throwTypeName)
  const rated = recs.filter((r) => isRated(r) && Number(r.distance) > 0)

  const usedTypes = typesByUse(rated)
  const preferredType = usedTypes[0] ?? prior?.preferredType ?? DEFAULT_TYPE

  // the aim error a of each throw type (σ = a·d), fitted to the 1本狙い of that type
  const aims = new Map()
  function aimError(type) {
    if (type === GASHA) type = preferredType
    if (aims.has(type)) return aims.get(type)
    let a0
    if (type === preferredType) a0 = prior ? prior.aimError(type) : AIM_DEFAULT[stickOf(type).key]
    else {
      // the player's main type, scaled as the average player's two types compare
      const ratio = prior
        ? clamp(prior.aimError(type) / prior.aimError(preferredType), AIM_RATIO[0], AIM_RATIO[1])
        : AIM_DEFAULT[stickOf(type).key] / AIM_DEFAULT[stickOf(preferredType).key]
      a0 = aimError(preferredType) * ratio
    }
    const rs = byType.get(type) ?? []
    const a = rs.length ? fitAim(rs, a0) : a0
    aims.set(type, a)
    return a
  }
  const byType = new Map()
  for (const r of rated) {
    if (!byType.has(r.throwTypeName)) byType.set(r.throwTypeName, [])
    byType.get(r.throwTypeName).push(r)
  }

  /** How often this player's stick reaches an isolated pin at distance d. */
  function reach(type, d) {
    return reachAt(type === GASHA ? preferredType : type, d, aimError(type))
  }

  const missPrior = prior ? prior.missRate : MISS_DEFAULT
  const misses = rated.filter((r) => Number(r.score) === 0).length
  const missRate = (misses + SHRINK_M * missPrior) / (rated.length + SHRINK_M)

  const moveCache = new Map()
  function move(type) {
    if (moveCache.has(type)) return moveCache.get(type)
    const base = prior ? prior.move(type) : TYPE_MOVE_DEFAULT[type] ?? MOVE_DEFAULT
    const along = []
    const lateral = []
    for (const r of recs) {
      if (r.throwTypeName !== type || !Array.isArray(r.moves)) continue
      for (const m of r.moves) {
        if (m.kind === 'fallen' && Number.isFinite(m.along)) {
          along.push(m.along)
          lateral.push(m.lateral ?? 0)
        }
      }
    }
    const n = along.length
    const mean = (along.reduce((a, b) => a + b, 0) + MOVE_K * base.along) / (n + MOVE_K)
    const varA = (along.reduce((a, b) => a + (b - mean) ** 2, 0) + MOVE_K * base.alongSd ** 2) / (n + MOVE_K)
    const varL = (lateral.reduce((a, b) => a + b * b, 0) + MOVE_K * base.lateralSd ** 2) / (n + MOVE_K)
    const out = { along: mean, alongSd: Math.sqrt(varA), lateralSd: Math.sqrt(varL), samples: n }
    moveCache.set(type, out)
    return out
  }

  const gashaScores = recs.filter((r) => r.throwTypeName === GASHA).map((r) => Number(r.score) || 0)
  const gashaPrior = prior ? prior.gashaMean : GASHA_DEFAULT_MEAN
  const gashaMean = (gashaScores.reduce((a, b) => a + b, 0) + MOVE_K * gashaPrior) / (gashaScores.length + MOVE_K)

  function count(type, d = null, width = 0.5) {
    return rated.filter(
      (r) => r.throwTypeName === type && (d == null || Math.abs(Number(r.distance) - d) <= width)
    ).length
  }

  // how often each throw type is used (all throws but ガシャ) — the share of a
  // type among everyone's throws decides whether it is still suggested
  const counts = new Map()
  for (const r of recs) if (r.throwTypeName !== GASHA) counts.set(r.throwTypeName, (counts.get(r.throwTypeName) ?? 0) + 1)
  const usage = { counts, total: [...counts.values()].reduce((a, b) => a + b, 0) }

  return { uid: ++skillIds, reach, aimError, missRate, preferredType, usedTypes, move, gashaMean, count, usage, total: recs.length }
}

/** The average player: everyone's records pooled (used for guests and as the prior). */
export function buildAverageSkill(users = []) {
  return buildSkill(users.flatMap((u) => u.throwRecords ?? []))
}

/**
 * Skill model per player of a game (player id → model). Guests get the average
 * player. With learned models (`modelSet`, lib/learning.js) each player also
 * gets theirs as `learned` — their own once they have 20 一品狙い of a type.
 */
export function skillsForGame(game, users = [], modelSet = null) {
  const average = buildAverageSkill(users)
  average.learned = modelsFor(modelSet, null)
  // where fallen pins land: everyone's recorded moves, shared by every thrower
  const flights = buildFlights(users)
  average.flights = flights
  const map = new Map()
  for (const team of game?.teams ?? []) {
    for (const p of team.players) {
      const user = p.user ? users.find((u) => u.id === p.user.id || u.name === p.user.name) : null
      if (!user) {
        map.set(p.id, average)
        continue
      }
      const sk = buildSkill(user.throwRecords, average)
      sk.learned = modelsFor(modelSet, user.name)
      sk.flights = flights
      map.set(p.id, sk)
    }
  }
  return { average, byPlayer: map }
}

/** Reach (stand-in) of a player, as the learned 一品狙い models start from it. */
export function reachOf(skill) {
  return (type, d) => skill.reach(type, d)
}

/** The players as the learning replays them: [{ name, records, reachOf }]. */
export function learningPlayers(users = []) {
  const average = buildAverageSkill(users)
  return users.map((u) => ({ name: u.name, records: u.throwRecords ?? [], reachOf: reachOf(buildSkill(u.throwRecords, average)) }))
}
