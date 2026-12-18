// Field geometry shared by the demo (manual mapping) and the future photo
// version. Ground coordinates are in metres with the throwing position — the
// centre of the mölkkaari — at (0, 0); +y points toward the skittles and +x to
// the right as seen by the thrower. Throw records keep these coordinates, and
// every distance is the straight-line distance between two of these points.

export const ORIGIN = Object.freeze({ x: 0, y: 0 })
export const PIN_SPACING = 0.06 // skittles touch in the starting rack (≈5.9 cm wide)
export const RACK_DISTANCE = 4 // front row of the starting rack, metres from the mölkkaari (our house rule)
const ROW_STEP = PIN_SPACING * Math.sin(Math.PI / 3) // rows nest like circles

// Rows of the starting rack, back row first (same as the score keys).
export const RACK_ROWS = [
  [7, 9, 8],
  [5, 11, 12, 6],
  [3, 10, 4],
  [1, 2],
]

// A dragged pin snaps to this grid unless that would land it on another pin.
export const SNAP_STEP = 0.1
// Movement below this is treated as "did not move" (hand placement noise).
export const MOVE_EPSILON = 0.005

// A rough court for the simulation: anything thrown past it is set at its edge.
export const COURT = Object.freeze({ minX: -3, maxX: 3, minY: 0.5, maxY: 12 })

export const round2 = (v) => Math.round(v * 100) / 100
export const round1 = (v) => Math.round(v * 10) / 10

export function initialField() {
  const pins = []
  RACK_ROWS.forEach((row, ri) => {
    const depth = RACK_ROWS.length - 1 - ri // 0 = front row
    const y = RACK_DISTANCE + depth * ROW_STEP
    row.forEach((n, i) => {
      const x = (i - (row.length - 1) / 2) * PIN_SPACING
      pins.push({ n, x: round2(x) + 0, y: round2(y) })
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
  return { pins: [...pins].sort((a, b) => a - b), x: round2(c.x), y: round2(c.y) }
}

/**
 * Where a pin dropped at `point` ends up: on the 10 cm grid, unless another
 * pin already stands there, in which case the raw position (to the cm) is kept.
 */
export function snapPoint(point, field, movingN) {
  const snapped = {
    x: round2(Math.round(point.x / SNAP_STEP) * SNAP_STEP),
    y: round2(Math.round(point.y / SNAP_STEP) * SNAP_STEP),
  }
  const clash = field.some((p) => p.n !== movingN && dist(p, snapped) < PIN_SPACING)
  const out = clash ? { x: round2(point.x), y: round2(point.y) } : snapped
  return { x: out.x + 0, y: out.y + 0 } // +0 turns -0 into 0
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
 * Everything a coordinate-based throw record needs, from the field before and
 * after the throw. `fallen` = the pins that fell (one pin = the score's number).
 */
export function coordRecordFields({ before, after, aimPins, fallen, score, throwTypeName }) {
  const aim = aimTarget(before, aimPins)
  const isGasha = throwTypeName === 'ガシャ'
  const isSuccessful = isGasha ? score > 0 : score > 0 && aimPins.some((n) => fallen.includes(n))
  return {
    distance: throwDistance(aim),
    distanceSource: 'coord',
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

/** The first throw of a game: nobody has thrown yet, the pins still stand in the rack. */
export function isOpeningThrow(game) {
  return !!game && game.teams.every((t) => t.turnHistory.length === 0)
}

/** A viewport (metres) around the pins, with margins and a fixed aspect ratio. */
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
