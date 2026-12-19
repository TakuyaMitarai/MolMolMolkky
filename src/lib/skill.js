// How good a player is, estimated from their throw records — the numbers the
// strategy simulation draws from. Few records are pulled toward a prior: the
// average of everyone ("平均プレイヤー"), and below that a built-in default.
//
//   hit rate   by throw type and distance (kernel-weighted, shrunk: m = 10).
//              A hit is a success: the aimed pin fell and nothing else did
//              (one pin is the only thing a 一品狙い aims at). A throw that also
//              brought down other pins is a miss here.
//              The player's main type (most used) is pulled toward the average
//              player's; every other type is pulled toward the player's main
//              type, adjusted by how the average player compares the two. So a
//              type someone has never thrown rates like their usual throw, not
//              like everyone else's.
//   miss rate  share of 0-point throws
//   movement   how far a fallen pin travels (along / across the throw), by type
//   gasha      how many pins a ガシャ throw knocks down on average
//
// Distances come from coordinates when a record has them, otherwise from the
// distance picked by hand in older versions — both are just `record.distance`.

import { GASHA, LOW_FLY, HIGH_FLY, isRated } from './throwTypes.js'
import { cleanShare } from './physics.js'
import { modelsFor } from './learning.js'
import { buildFlights } from './flight.js'

const SHRINK_M = 10
const MOVE_K = 5
const KERNEL_SD = 0.6 // m
const TABLE_STEP = 0.1 // m
const TABLE_MAX = 15 // m
const MISS_DEFAULT = 0.12
// how crowded the pins a player aimed at were, on average (chance that others
// fall with the aimed pin) — when nothing is known yet
const CROWD_DEFAULT = 0.15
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

/** Built-in hit rate when nobody has data yet: ~92 % at the rack, falling with distance. */
export function defaultHitRate(d) {
  return clamp(0.92 - 0.075 * (d - 3.5), 0.2, 0.92)
}

// Weighted pool-adjacent-violators: the closest non-increasing sequence, where
// spots backed by more throws move less. Works in place.
function decreasingFit(values, weights) {
  const blocks = [] // { v, w, len }
  for (let i = 0; i < values.length; i++) {
    blocks.push({ v: values[i], w: weights[i], len: 1 })
    while (blocks.length > 1 && blocks[blocks.length - 2].v < blocks[blocks.length - 1].v) {
      const b = blocks.pop()
      const a = blocks.pop()
      const w = a.w + b.w
      blocks.push({ v: (a.v * a.w + b.v * b.w) / w, w, len: a.len + b.len })
    }
  }
  let i = 0
  for (const b of blocks) for (let k = 0; k < b.len; k++) values[i++] = b.v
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

  const size = Math.round(TABLE_MAX / TABLE_STEP) + 1
  // kernel-weighted rate of `rs`, shrunk toward p0(d), never rising with distance
  function smooth(rs, p0) {
    const t = new Float64Array(size)
    const weight = new Float64Array(size)
    for (let i = 0; i < size; i++) {
      const d = i * TABLE_STEP
      let s = 0
      let n = 0
      for (const r of rs) {
        const w = Math.exp(-((Number(r.distance) - d) ** 2) / (2 * KERNEL_SD * KERNEL_SD))
        n += w
        if (r.isSuccessful) s += w
      }
      t[i] = (s + SHRINK_M * p0(d)) / (n + SHRINK_M)
      weight[i] = n + SHRINK_M
    }
    decreasingFit(t, weight) // farther is never easier
    return t
  }
  const at = (t, d) => t[clamp(Math.round(d / TABLE_STEP), 0, t.length - 1)]

  const usedTypes = typesByUse(rated)
  const preferredType = usedTypes[0] ?? prior?.preferredType ?? DEFAULT_TYPE

  const tables = new Map()
  function table(type) {
    if (tables.has(type)) return tables.get(type)
    const rs = rated.filter((r) => r.throwTypeName === type)
    let p0
    if (type === preferredType) {
      p0 = (d) => (prior ? prior.hitRate(type, d) : defaultHitRate(d))
    } else {
      const main = table(preferredType)
      // how the average player does with this type compared with the main one
      const factor = (d) =>
        prior ? clamp(prior.hitRate(type, d) / Math.max(0.05, prior.hitRate(preferredType, d)), 0.5, 1.5) : 1
      p0 = (d) => clamp(at(main, d) * factor(d), 0.02, 0.98)
    }
    const t = smooth(rs, p0)
    tables.set(type, t)
    return t
  }

  function hitRate(type, d) {
    return at(table(type === GASHA ? preferredType : type), d)
  }

  // How crowded this player's targets were: their success rate was measured on
  // such pins, so reach = success ÷ (1 − this). Taken from the field before each
  // 一品狙い (fieldBefore) with the stick of its throw type — the share of a
  // reached throw that does not end as "only the target" (physics.js
  // cleanShare) — pulled toward everyone's value while there are few.
  const crowds = rated
    .filter((r) => Array.isArray(r.fieldBefore) && r.aim?.pins?.length === 1)
    .map((r) => Math.min(0.9, Math.max(0, 1 - cleanShare(r.fieldBefore, r.aim.pins[0], r.throwTypeName))))
  const crowdPrior = prior ? prior.crowdBase : CROWD_DEFAULT
  const crowdBase = (crowds.reduce((a, b) => a + b, 0) + SHRINK_M * crowdPrior) / (crowds.length + SHRINK_M)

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

  return { uid: ++skillIds, hitRate, missRate, crowdBase, preferredType, usedTypes, move, gashaMean, count, usage, total: recs.length }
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
  return (type, d) => Math.min(0.97, skill.hitRate(type, d) / (1 - skill.crowdBase))
}

/** The players as the learning replays them: [{ name, records, reachOf }]. */
export function learningPlayers(users = []) {
  const average = buildAverageSkill(users)
  return users.map((u) => ({ name: u.name, records: u.throwRecords ?? [], reachOf: reachOf(buildSkill(u.throwRecords, average)) }))
}
