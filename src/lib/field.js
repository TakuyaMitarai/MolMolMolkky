// Field geometry shared by the demo (manual mapping) and the future photo
// version. Ground coordinates are in metres with the throwing position — the
// centre of the mölkkaari — at (0, 0); +y points toward the skittles and +x to
// the right as seen by the thrower. Throw records keep these coordinates, and
// every distance is the straight-line distance between two of these points.

import { GASHA, AIM_MULTI, AIM_BREAK, AIM_SINGLE } from './throwTypes.js'

export const ORIGIN = Object.freeze({ x: 0, y: 0 })
export const PIN_DIAMETER = 0.059 // a Mölkky skittle is 59 mm across
export const PIN_SPACING = PIN_DIAMETER // skittles touch in the starting rack
export const PIN_RADIUS = PIN_DIAMETER / 2
export const RACK_DISTANCE = 4 // front row of the starting rack, metres from the mölkkaari (our house rule)
const ROW_STEP = PIN_SPACING * Math.sin(Math.PI / 3) // rows nest like circles

// Rows of the starting rack, back row first (same as the score keys).
export const RACK_ROWS = [
  [7, 9, 8],
  [5, 11, 12, 6],
  [3, 10, 4],
  [1, 2],
]

// Movement below this is treated as "did not move" (hand placement noise).
export const MOVE_EPSILON = 0.005

// Where a pin can be put on the map (and how far the map slides):
// up to 15 m ahead of the mölkkaari and 15 m to each side.
export const FIELD_LIMIT = Object.freeze({ minX: -15, maxX: 15, minY: 0, maxY: 15 })
// The simulation keeps pins inside the same area (and not right on the mölkkaari).
export const COURT = Object.freeze({ minX: FIELD_LIMIT.minX, maxX: FIELD_LIMIT.maxX, minY: 0.5, maxY: FIELD_LIMIT.maxY })

// The mölkkaari is 72 cm long and centred on (0, 0). Everyone is right-handed
// and holds the stick out to the right, so the centre of the stick is released
// somewhere between x = -6 cm and x = +47 cm (throws vary within this range).
export const MOLKKAARI_LENGTH = 0.72
export const THROW_ZONE = Object.freeze({ minX: -0.06, maxX: 0.47 })

// 低弾道飛ばし: the 22 cm stick skims toward the pin, so its lane is the stick
// plus 3 cm on each side: 28 cm wide, 14 cm each side of the line. The lane
// runs on past the target (the stick and the pin keep going), up to 20 m from
// the release point.
export const STICK_LENGTH = 0.22
export const LANE_HALF_WIDTH = STICK_LENGTH / 2 + 0.03
export const LANE_LENGTH = 20

export const round2 = (v) => Math.round(v * 100) / 100
const round3 = (v) => Math.round(v * 1000) / 1000 + 0 // to the mm (+0: no -0)
const round4 = (v) => Math.round(v * 10000) / 10000 + 0 // to 0.1 mm
export const round1 = (v) => Math.round(v * 10) / 10

export function initialField() {
  const pins = []
  RACK_ROWS.forEach((row, ri) => {
    const depth = RACK_ROWS.length - 1 - ri // 0 = front row
    const y = RACK_DISTANCE + depth * ROW_STEP
    row.forEach((n, i) => {
      const x = (i - (row.length - 1) / 2) * PIN_SPACING
      // to 0.1 mm: rounding the nested rows coarser would push touching pins into each other
      pins.push({ n, x: round4(x), y: round4(y) })
    })
  })
  return pins.sort((a, b) => a.n - b.n)
}

export function cloneField(field) {
  return field.map((p) => ({ n: p.n, x: p.x, y: p.y }))
}

export function pinOf(field, n) {
  return field.find((p) => p.n === n) ?? null
}

export function dist(a, b = ORIGIN) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** Distance of a throw: from the throwing position (0, 0) to the target. */
export function throwDistance(target) {
  return round1(dist(target, ORIGIN))
}

export function centroid(points) {
  if (!points.length) return { x: 0, y: 0 }
  const s = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 })
  return { x: s.x / points.length, y: s.y / points.length }
}

/** The target of an aim (one pin, or the centre of a group of pins). */
export function aimTarget(field, pins) {
  const pts = pins.map((n) => pinOf(field, n)).filter(Boolean)
  const c = centroid(pts)
  return { pins: [...pins].sort((a, b) => a - b), x: round4(c.x), y: round4(c.y) }
}

// Pins on the map are solid: two skittles' centres are never closer than one
// diameter. `others` = the pins that stay where they are.
function pushOut(p, others, away = { x: 1, y: 0 }) {
  let x = p.x
  let y = p.y
  for (let it = 0; it < 8; it++) {
    let moved = false
    for (const q of others) {
      const dx = x - q.x
      const dy = y - q.y
      const d = Math.hypot(dx, dy)
      if (d >= PIN_DIAMETER - 1e-9) continue
      const [ux, uy] = d > 1e-9 ? [dx / d, dy / d] : [away.x, away.y]
      x = q.x + ux * PIN_DIAMETER
      y = q.y + uy * PIN_DIAMETER
      moved = true
    }
    if (!moved) break
  }
  return { x, y }
}

const SLIDE_STEP = 0.005 // m: a dragged pin moves in steps smaller than a pin, so it never jumps through one
const SLIDE_STEPS = 1200

/**
 * Drag pin `n` from where it is toward `to`, continuously (no grid): it moves
 * in small steps and, when it touches another pin, slides around it instead
 * of passing through or landing on it. Where it ends up, to the mm.
 */
export function slidePin(field, n, to) {
  const me = field.find((p) => p.n === n)
  const goal = clampToField(to)
  if (!me) return { x: round3(goal.x), y: round3(goal.y) }
  const others = field.filter((p) => p.n !== n)
  let p = { x: me.x, y: me.y }
  for (let i = 0; i < SLIDE_STEPS; i++) {
    const dx = goal.x - p.x
    const dy = goal.y - p.y
    const d = Math.hypot(dx, dy)
    if (d < 1e-4) break
    const s = Math.min(SLIDE_STEP, d)
    const q = pushOut({ x: p.x + (dx / d) * s, y: p.y + (dy / d) * s }, others, { x: dx / d, y: dy / d })
    const moved = Math.hypot(q.x - p.x, q.y - p.y)
    p = q
    if (moved < 1e-5) break // blocked straight on: it stays touching
  }
  return { x: round3(p.x), y: round3(p.y) }
}

/** Put pin `n` at `to` (a tap on the map): there, or the nearest spot where it touches no other pin. */
export function placePin(field, n, to) {
  const q = pushOut(clampToField(to), field.filter((p) => p.n !== n))
  return { x: round3(q.x), y: round3(q.y) }
}

/** Movement of each pin between two fields, split along / across the throw. */
export function moveOf(from, to) {
  const len = Math.hypot(from.x, from.y) || 1
  const ux = from.x / len
  const uy = from.y / len
  const dx = to.x - from.x
  const dy = to.y - from.y
  return {
    distance: round2(Math.hypot(dx, dy)),
    along: round2(dx * ux + dy * uy), // + = farther from the thrower
    lateral: round2(dx * uy - dy * ux), // + = to the right
  }
}

/**
 * The moves stored with a throw record: every fallen pin (even one that fell in
 * place) and every other pin that was pushed by more than MOVE_EPSILON.
 */
export function buildMoves(before, after, fallen = []) {
  const fallenSet = new Set(fallen)
  const moves = []
  for (const p of before) {
    const q = pinOf(after, p.n)
    if (!q) continue
    const moved = dist(p, q) > MOVE_EPSILON
    if (!moved && !fallenSet.has(p.n)) continue
    const m = moveOf(p, q)
    moves.push({
      n: p.n,
      kind: fallenSet.has(p.n) ? 'fallen' : 'pushed',
      from: { x: p.x, y: p.y },
      to: { x: q.x, y: q.y },
      distance: m.distance,
      along: m.along,
      lateral: m.lateral,
    })
  }
  return moves.sort((a, b) => a.n - b.n)
}

/**
 * Whether a throw counts as a success.
 *   ガシャ     any pin fell
 *   otherwise  exactly one pin fell and it is the aimed one — a 一品狙い that
 *              brought down other pins too is a failure, and so is a single pin
 *              that was not the one aimed at
 */
export function coordSuccess({ aimPins, fallen, score, throwTypeName, aimKind = null }) {
  // 複数ピン狙い (k pins): success = exactly k pins fell (k points). Older 複数ピン
  // records have no aim and no success.
  if (aimKind === AIM_MULTI) return aimPins?.length >= 2 && fallen.length === aimPins.length
  // ガシャ is a 12本狙い: a success only when all 12 fell
  if (throwTypeName === GASHA || aimKind === AIM_BREAK) return fallen.length === 12
  return fallen.length === 1 && aimPins.includes(fallen[0])
}

/**
 * Everything a coordinate-based throw record needs, from the field before and
 * after the throw. `fallen` = the pins that fell (one pin = the score's number).
 */
export function coordRecordFields({ before, after, aimPins, fallen, score, throwTypeName, aimKind = AIM_SINGLE }) {
  // the distance is to the middle of the aimed pins (older 複数ピン had no aim: what fell)
  const aim = aimPins?.length && !(aimKind === AIM_MULTI && aimPins.length < 2) ? aimTarget(before, aimPins) : null
  const where = aim ?? aimTarget(before, fallen)
  const isSuccessful = coordSuccess({ aimPins, fallen, score, throwTypeName, aimKind })
  return {
    distance: throwDistance(where),
    distanceSource: 'coord',
    aimKind,
    aim,
    fallen: [...fallen].sort((a, b) => a - b),
    moves: buildMoves(before, after, fallen),
    isSuccessful,
  }
}

/** Whole-metre bucket for charts that use the 4–12 m axis. */
export function distanceBin(d) {
  const v = Number(d) || 0
  return Math.min(12, Math.max(4, Math.round(v)))
}

/** Groups of pins standing close together (each pin within `link` of another). */
export function clusters(field, link = 0.14, minSize = 3) {
  const seen = new Set()
  const out = []
  for (const p of field) {
    if (seen.has(p.n)) continue
    const group = []
    const stack = [p]
    seen.add(p.n)
    while (stack.length) {
      const q = stack.pop()
      group.push(q.n)
      for (const r of field) {
        if (!seen.has(r.n) && dist(q, r) <= link) {
          seen.add(r.n)
          stack.push(r)
        }
      }
    }
    if (group.length >= minSize) out.push(group.sort((a, b) => a - b))
  }
  return out
}

/** Keep a point on the court (used by the simulation for pins thrown far out). */
export function clampToCourt(p) {
  return {
    x: Math.min(COURT.maxX, Math.max(COURT.minX, p.x)),
    y: Math.min(COURT.maxY, Math.max(COURT.minY, p.y)),
  }
}

/** Keep a point where pins can be put on the map. */
export function clampToField(p) {
  return {
    x: Math.min(FIELD_LIMIT.maxX, Math.max(FIELD_LIMIT.minX, p.x)),
    y: Math.min(FIELD_LIMIT.maxY, Math.max(FIELD_LIMIT.minY, p.y)),
  }
}

/**
 * Pins in the way of a 低弾道飛ばし at pin `n` released from (x0, 0). The lane
 * is 28 cm wide and runs from the release point through the target and on,
 * 20 m in all — pins in front of, beside and behind the target count. A pin
 * is in the way when any part of it is inside the lane (its edge within 14 cm
 * of the line).
 */
export function laneBlockers(field, n, x0) {
  const t = pinOf(field, n)
  if (!t) return []
  const dx = t.x - x0
  const dy = t.y
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const out = []
  for (const p of field) {
    if (p.n === n) continue
    const rx = p.x - x0
    const ry = p.y
    const along = rx * ux + ry * uy
    const across = Math.abs(rx * uy - ry * ux)
    const overlapsLength = along + PIN_RADIUS > 0 && along - PIN_RADIUS < Math.max(LANE_LENGTH, len + PIN_RADIUS)
    if (overlapsLength && across - PIN_RADIUS < LANE_HALF_WIDTH) out.push(p.n)
  }
  return out
}

const LANE_STEP_CM = 1
/**
 * Where a 低弾道飛ばし at pin `n` can be released: the right-most point of the
 * throwing zone (1 cm steps) with a clear lane, or null when every lane is
 * blocked. One clear point is enough — the release point varies anyway.
 */
export function lowFlyRelease(field, n) {
  const steps = Math.round((THROW_ZONE.maxX - THROW_ZONE.minX) * 100 / LANE_STEP_CM)
  for (let i = 0; i <= steps; i++) {
    const x0 = round2(THROW_ZONE.maxX - (i * LANE_STEP_CM) / 100)
    if (laneBlockers(field, n, x0).length === 0) return x0
  }
  return null
}

/** A 低弾道飛ばし can reach pin `n` from somewhere in the throwing zone. */
export function canLowFly(field, n) {
  return lowFlyRelease(field, n) !== null
}

/** The first throw of a game: nobody has thrown yet, the pins still stand in the rack. */
export function isOpeningThrow(game) {
  return !!game && game.teams.every((t) => t.turnHistory.length === 0)
}

/** A viewport (metres) around the pins, with margins and a fixed aspect ratio. */
/**
 * A view of every pin with room around it (more room when they are spread out),
 * centred, with the same wide margin on both sides so no pin starts under the
 * map's zoom buttons on the right.
 */
export function pickView(field, aspect = 0.6) {
  const xs = field.map((p) => p.x)
  const ys = field.map((p) => p.y)
  const spanX = Math.max(...xs) - Math.min(...xs)
  const span = Math.max(spanX, Math.max(...ys) - Math.min(...ys))
  const m = 0.12 + 0.08 * span
  const side = m + 0.2 * Math.max(0.6, spanX + 2 * m)
  return fitView(field, { left: side, right: side, back: m, front: m, minW: 0.6, aspect })
}

export function fitView(field, { left = 0.4, right = 0.4, back = 0.3, front = 0.4, minW = 1, aspect = 0.8 } = {}) {
  const xs = field.map((p) => p.x)
  const ys = field.map((p) => p.y)
  const x0 = Math.min(...xs) - left
  const x1 = Math.max(...xs) + right
  const y0 = Math.min(...ys) - back
  const y1 = Math.max(...ys) + front
  let w = Math.max(minW, x1 - x0)
  let h = y1 - y0
  // grow the short side so h / w === aspect, keeping the margin box centred
  if (h / w < aspect) h = w * aspect
  else w = h / aspect
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  return { minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2 }
}
