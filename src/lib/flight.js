// Where a fallen pin lands, for the strategy simulation (demo).
//
// Every coordinate record keeps how each fallen pin moved (`moves`: along the
// throw and to the side). The simulation draws a landing from those real moves
// (bootstrap: one recorded move, picked at random, with a little jitter), by
// throw type and by how the pin fell:
//   hit     the stick hit it (the aimed pin, or the front pin of a k本狙い)
//   chain   another pin knocked it over — these usually travel less
// With few records of a kind, the draw comes partly from the parametric
// stand-in (skill.move: a normal spread around the type's mean), in the share
// n / (n + FLIGHT_K) for the records.
//
// The move is applied in the direction the pin was pushed: the throw for a pin
// the stick hit, and, for a pin knocked by another, between that pin's own
// direction and the line from it — see strategy.js (placeFallen).

import { GASHA } from './throwTypes.js'

const FLIGHT_K = 15 // records of a kind before the draws come mostly from them
const JITTER = 0.04 // m: a recorded move is not repeated to the centimetre

function gauss(rng) {
  const u = Math.max(rng(), 1e-12)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng())
}

/** The pin the stick met first in a record: the aimed pin, the front of a group, or the nearest that fell. */
export function directPin(r) {
  const fallen = Array.isArray(r.fallen) ? r.fallen : []
  if (!fallen.length) return null
  const aim = r.aim?.pins ?? []
  const field = Array.isArray(r.fieldBefore) ? r.fieldBefore : null
  const dist = (n) => {
    const p = field?.find((q) => q.n === n) ?? r.moves?.find((m) => m.n === n)?.from
    return p ? Math.hypot(p.x, p.y) : Infinity
  }
  if (r.aimKind === 'single' && aim.length === 1) return fallen.includes(aim[0]) ? aim[0] : null
  const pool = r.aimKind === 'multi' && aim.length >= 2 ? aim.filter((n) => fallen.includes(n)) : fallen
  if (!pool.length) return null
  return pool.reduce((a, b) => (dist(b) < dist(a) ? b : a))
}

/** Pools of recorded moves by throw type and how the pin fell (everyone's records). */
export function buildFlights(users = []) {
  const pools = new Map()
  for (const u of users) {
    for (const r of u.throwRecords ?? []) {
      if (!Array.isArray(r.moves) || r.throwTypeName === GASHA || r.aimKind === 'break') continue
      const direct = directPin(r)
      for (const m of r.moves) {
        if (m.kind !== 'fallen' || !Number.isFinite(m.along)) continue
        if (!pools.has(r.throwTypeName)) pools.set(r.throwTypeName, { hit: [], chain: [] })
        pools.get(r.throwTypeName)[m.n === direct ? 'hit' : 'chain'].push([m.along, Number(m.lateral) || 0])
      }
    }
  }
  return {
    /** How many recorded moves of a kind there are. */
    count(type, role) {
      return pools.get(type)?.[role]?.length ?? 0
    },
    /** [along, lateral] from the records, or null when the stand-in should be used this time. */
    sample(type, role, rng) {
      const pool = pools.get(type)?.[role]
      const n = pool?.length ?? 0
      if (!n || rng() >= n / (n + FLIGHT_K)) return null
      const [a, l] = pool[Math.floor(rng() * n)]
      return [a + gauss(rng) * JITTER, l + gauss(rng) * JITTER]
    },
  }
}
