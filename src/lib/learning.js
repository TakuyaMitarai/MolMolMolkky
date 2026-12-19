// Learned models for the strategy (the method in §8 of the requirements).
// Plain JavaScript: small logistic regressions that run in the browser.
//
// Every model starts from a physics / stand-in value (the "start") and learns a
// correction from the records:   p = σ(logit(start) + w·x)
// With no records w = 0, so a model says exactly what the stand-in says.
//
// Every aimed throw ends in one of three ways (a 3-class logistic regression,
// the start as offsets: π_k ∝ exp(log(start_k / start_other) + w_k·x)):
//   success   1本狙い: only the aimed pin fell / k本狙い: exactly k pins fell
//   zero      nothing fell (a miss — three in a row and the team is out)
//   other     anything else (more or fewer pins, or another pin instead)
//
// Models, one per throw type: a registered player uses only their own models;
// everyone's models (scope '*', learned from every record) are for guests:
//   single      1本狙い: success / zero / other                       person / everyone
//   multi       k本狙い (k ≥ 2): success / zero / other               person / everyone
//   failTarget  1本狙い that ended in "other": did the aimed pin fall? person / everyone
//   failPin     1本狙い that ended in "other": did this pin fall?      person / everyone
//   spread      a pin fell: did the fall reach this pin near it?       everyone
//               (learned from every throw where something fell, ガシャ aside —
//               the times it did not spread count as much as the times it did)
// Inputs come from the field before the throw: the distance to the target and,
// for every other pin, its offset from the target turned to the throw
// direction (how close, how much ahead, how much to the side). For k本狙い, the
// aimed group: how many, how far, how tight, how wide across the throw, and how
// many other pins stand close to it.
//
// Learning, one Newton step per sample with a running precision matrix:
//   D ← γ·D + H                       H = p(1−p)·x·xᵀ (two classes: the softmax
//                                     Hessian ⊗ x·xᵀ); γ < 1 forgets old throws
//   w ← w + (λI + D)⁻¹ · gradient     λ keeps w near 0 (the start) while data is short
// Rebuilding from the records replays them in date order with the same steps.
// Most pins never fall, so pins far from the action are left out of the
// samples and the models are judged by calibration and log loss, not accuracy.

import { PIN_SPACING } from './field.js'
import { RELEASE_REF, spreadPrior, stickGeometry, stickOutcomes } from './physics.js'
import { GASHA } from './throwTypes.js'

// a model's data (throws) before the throws it predicts are offered as candidates
// (it learns from the first throw; until then the type is simply not suggested)
export const SHOW_AT = 50
const HALF_LIFE = 100 // person models: a throw 100 throws ago counts half
const LAMBDA = 4 // prior strength (toward the stand-in)
const LAMBDA3 = 10 // the 3-class models: one surprising throw should not move them far
export const GATE = 0.45 // m between pin edges: farther pins are not modelled
export const MISS_GATE = 0.6 // m between centres: where a near miss can land
const NEAR_SCALE = 0.08 // m
const NEAR_MISS = 0.45 // stand-in: a miss knocks one pin within MISS_GATE
const STANDIN_DRAWS = 200 // k本狙い stand-in: simulated throws per group

// inputs per class, and the classes of each kind (3 = success / zero / other)
const FEATS = { single: 5, multi: 6, failTarget: 4, failPin: 10, spread: 5 }
const CLASSES = { single: 3, multi: 3 }
const dimOf = (kind) => FEATS[kind] * ((CLASSES[kind] ?? 2) - 1)
export const MODEL_KINDS = Object.keys(FEATS)
export const SUCCESS = 0
export const ZERO = 1
export const OTHER = 2

const EPS = 0.002
const sat = (v) => v / (1 + v) // 0 → 0, 1 → 0.5, many → 1
const clampP = (p) => Math.min(1 - EPS, Math.max(EPS, p))
export const logit = (p) => {
  const q = clampP(p)
  return Math.log(q / (1 - q))
}
export const sigmoid = (z) => 1 / (1 + Math.exp(-z))

// ---------- one model ----------
export function newModel(kind, scope, type) {
  const dim = dimOf(kind)
  return {
    kind,
    scope, // '*' = everyone, otherwise the player's name
    type,
    dim, // number of weights
    feats: FEATS[kind], // inputs per class
    lambda: CLASSES[kind] ? LAMBDA3 : LAMBDA,
    gamma: scope === '*' || kind === 'spread' ? 1 : Math.pow(0.5, 1 / HALF_LIFE),
    w: new Float64Array(dim),
    D: new Float64Array(dim * dim),
    n: 0, // samples learned
    throws: 0, // throws learned (for the 20-throw switch)
  }
}

export function predict(model, start, x) {
  if (!model) return clampP(start)
  let z = logit(start)
  for (let i = 0; i < model.dim; i++) z += model.w[i] * x[i]
  return sigmoid(z)
}

/** The start of a 3-class model as probabilities (each at least EPS, summing to 1). */
function normStart(starts) {
  const a = starts.map(clampP)
  const t = a[0] + a[1] + a[2]
  return a.map((v) => v / t)
}

/** [P(success), P(zero), P(other)] — the start, corrected by the model (null = the start). */
export function predict3(model, starts, x) {
  const st = normStart(starts)
  let zA = Math.log(st[SUCCESS] / st[OTHER])
  let zZ = Math.log(st[ZERO] / st[OTHER])
  if (model) {
    const f = model.feats
    for (let i = 0; i < f; i++) {
      zA += model.w[i] * x[i]
      zZ += model.w[f + i] * x[i]
    }
  }
  const m = Math.max(zA, zZ, 0)
  const eA = Math.exp(zA - m)
  const eZ = Math.exp(zZ - m)
  const eO = Math.exp(-m)
  const t = eA + eZ + eO
  return [eA / t, eZ / t, eO / t]
}

/** Learn one 3-class sample (cls = SUCCESS, ZERO or OTHER). Returns the prediction before learning. */
export function learn3(model, starts, x, cls) {
  const p = predict3(model, starts, x)
  const f = model.feats
  const n = model.dim
  const pa = p[SUCCESS]
  const pz = p[ZERO]
  const h = [
    [pa * (1 - pa), -pa * pz],
    [-pa * pz, pz * (1 - pz)],
  ]
  for (let a = 0; a < 2; a++)
    for (let b = 0; b < 2; b++)
      for (let i = 0; i < f; i++) for (let j = 0; j < f; j++) model.D[(a * f + i) * n + b * f + j] += h[a][b] * x[i] * x[j]
  const g = new Float64Array(n)
  const ya = cls === SUCCESS ? 1 : 0
  const yz = cls === ZERO ? 1 : 0
  for (let i = 0; i < f; i++) {
    g[i] = (ya - pa) * x[i]
    g[f + i] = (yz - pz) * x[i]
  }
  const delta = solve(model, g)
  for (let i = 0; i < n; i++) model.w[i] += delta[i]
  model.n += 1
  return p
}

/** Forget a little of the past (person models), once per throw. */
export function decay(model) {
  if (model.gamma >= 1) return
  for (let i = 0; i < model.D.length; i++) model.D[i] *= model.gamma
}

// solve (λI + D)·δ = g for a small dense system (Gaussian elimination)
function solve(model, g) {
  const n = model.dim
  const A = new Float64Array(n * n)
  for (let i = 0; i < n * n; i++) A[i] = model.D[i]
  for (let i = 0; i < n; i++) A[i * n + i] += model.lambda
  const b = Float64Array.from(g)
  for (let c = 0; c < n; c++) {
    let piv = c
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[piv * n + c])) piv = r
    if (piv !== c) {
      for (let k = 0; k < n; k++) [A[c * n + k], A[piv * n + k]] = [A[piv * n + k], A[c * n + k]]
      ;[b[c], b[piv]] = [b[piv], b[c]]
    }
    const d = A[c * n + c] || 1e-12
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / d
      if (!f) continue
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k]
      b[r] -= f * b[c]
    }
  }
  const x = new Float64Array(n)
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r]
    for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k]
    x[r] = s / (A[r * n + r] || 1e-12)
  }
  return x
}

/**
 * Learn whether pin j fell when several pins around it fell (noisy-OR): it stays
 * up only if no fallen pin knocks it over, P(fell) = 1 − Π(1 − q_i), each
 * q_i = σ(logit(start_i) + w·x_i). Returns P before learning.
 */
export function learnAny(model, sources, y) {
  const n = model.dim
  let keep = 1
  const grad = new Float64Array(n) // dP/dw = keep · Σ q_i x_i
  const qs = sources.map(({ start, x }) => predict(model, start, x))
  for (const q of qs) keep *= 1 - q
  for (let k = 0; k < sources.length; k++) {
    const x = sources[k].x
    for (let i = 0; i < n; i++) grad[i] += qs[k] * x[i]
  }
  for (let i = 0; i < n; i++) grad[i] *= keep
  const P = Math.min(1 - EPS, Math.max(EPS, 1 - keep))
  const v = P * (1 - P)
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) model.D[i * n + j] += (grad[i] * grad[j]) / v
  const g = Array.from(grad, (d) => ((y - P) / v) * d)
  const delta = solve(model, g)
  for (let i = 0; i < n; i++) model.w[i] += delta[i]
  model.n += 1
  return P
}

/** P(pin falls) when the pins in `sources` ([{ start, x }]) have fallen around it. */
export function predictAny(model, sources) {
  let keep = 1
  for (const { start, x } of sources) keep *= 1 - predict(model, start, x)
  return 1 - keep
}

/** Learn one sample (y = 0 or 1). */
export function learn(model, start, x, y) {
  const p = predict(model, start, x)
  const h = p * (1 - p)
  const n = model.dim
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) model.D[i * n + j] += h * x[i] * x[j]
  const g = x.map((v) => (y - p) * v)
  const delta = solve(model, g)
  for (let i = 0; i < n; i++) model.w[i] += delta[i]
  model.n += 1
}

// ---------- inputs ----------
/** Unit vector of a throw at (tx, ty), from the middle of the release range. */
export function direction(tx, ty) {
  const ex = tx - RELEASE_REF.x
  const ey = ty - RELEASE_REF.y
  const len = Math.sqrt(ex * ex + ey * ey) || 1
  return [ex / len, ey / len]
}

/** Another pin seen from a pin: offset (dx, dy) turned to the throw direction (ux, uy). */
export function relation(dx, dy, ux, uy) {
  const d = Math.sqrt(dx * dx + dy * dy)
  const gap = Math.max(0, d - PIN_SPACING)
  const cos = d ? (dx * ux + dy * uy) / d : 1 // +1 ahead (farther along the throw), −1 behind
  const sin = d ? Math.abs(dx * uy - dy * ux) / d : 0
  return { gap, cos, sin, near: Math.exp(-gap / NEAR_SCALE), prior: spreadPrior(dx, dy, ux, uy) }
}

/** Per-pin inputs: [1, near, near·cos, near·sin, gap/GATE]. */
export function pinInputs(rel) {
  return [1, rel.near, rel.near * rel.cos, rel.near * rel.sin, rel.gap / GATE]
}
/** failPin inputs: the pin inputs, kept apart for "the target fell" (T) and "it did not". */
export function failPinInputs(rel, fell) {
  const p = pinInputs(rel)
  return fell ? [...p, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, ...p]
}

/**
 * Everything about a target in a field: distance, throw direction, the other
 * pins around it and the physics collateral. `field` = [{ n, x, y }].
 */
export function targetContext(field, n) {
  const t = field.find((p) => p.n === n)
  if (!t) return null
  const [ux, uy] = direction(t.x, t.y)
  const around = []
  let keep = 1
  let sumNear = 0
  let sumAhead = 0
  let sumSide = 0
  let nearCount = 0
  for (const p of field) {
    if (p.n === n) continue
    const dx = p.x - t.x
    const dy = p.y - t.y
    if (dx > MISS_GATE || dx < -MISS_GATE || dy > MISS_GATE || dy < -MISS_GATE) continue // far away (most pins)
    const centre = Math.sqrt(dx * dx + dy * dy)
    if (centre < MISS_GATE) nearCount += 1
    const rel = relation(dx, dy, ux, uy)
    keep *= 1 - rel.prior
    if (rel.gap > GATE && centre >= MISS_GATE) continue
    around.push({ n: p.n, rel, centre })
    if (rel.gap <= GATE) {
      sumNear += rel.near
      sumAhead += rel.near * Math.max(rel.cos, 0)
      sumSide += rel.near * rel.sin
    }
  }
  const d = Math.hypot(t.x, t.y)
  // stand-in: a stick that misses the target knocks a pin within MISS_GATE
  const missHit = nearCount ? 1 - Math.pow(1 - NEAR_MISS / nearCount, nearCount) : 0
  return {
    n,
    d,
    ux,
    uy,
    around,
    nearCount,
    missHit,
    collateral: 1 - keep,
    // inputs kept about 0–2 (sat squashes "how many pins close by"), so one throw
    // moves a model a little, not to an extreme
    successX: [1, (d - 4) / 4, sat(sumNear), sat(sumAhead), sat(sumSide)],
    failTargetX: [1, (d - 4) / 4, sat(sumNear), sat(sumAhead)],
  }
}

/**
 * Starting values (the stand-in) for a 1本狙い at a target, given the player's
 * reach r. With the stick geometry (physics.js stickGeometry, by throw type)
 * the stick's width, the pins in front of the target and those beside it
 * decide what it touches (stickOutcomes). Without it, the old formula with
 * the collateral c and the chance m that a miss knocks a pin near the target:
 *   success r(1−c)   zero (1−r)(1−m)   other r·c + (1−r)·m
 *   failTarget = P(the target fell | other) = r·c / other
 */
export function startValues(ctx, reach, geo = null) {
  if (geo) return stickOutcomes(geo, reach, ctx.collateral)
  const r = reach
  const c = ctx.collateral
  const m = ctx.missHit ?? 0
  const other = r * c + (1 - r) * m
  return {
    single: [r * (1 - c), (1 - r) * (1 - m), other],
    failTarget: other > 0 ? (r * c) / other : 0.5,
  }
}

// ---------- k本狙い: the aimed group ----------
/**
 * The aimed group in a field: the pins (sorted), k, the front pin (nearest the
 * thrower — the one the stick meets first), the distance to the middle and the
 * inputs [1, distance, k, tightness, width across the throw, other pins close] (each about 0–2).
 */
export function groupContext(field, pins) {
  const G = []
  for (const n of pins) {
    const p = field.find((q) => q.n === n)
    if (p) G.push(p)
  }
  if (G.length < 2) return null
  let front = G[0]
  let cx = 0
  let cy = 0
  for (const p of G) {
    if (Math.hypot(p.x, p.y) < Math.hypot(front.x, front.y)) front = p
    cx += p.x / G.length
    cy += p.y / G.length
  }
  const [ux, uy] = direction(cx, cy)
  const gapOf = (a, b) => Math.max(0, Math.hypot(a.x - b.x, a.y - b.y) - PIN_SPACING)
  let tight = 0
  let across = 0
  for (const p of G) {
    let g = Infinity
    for (const q of G) if (q !== p) g = Math.min(g, gapOf(p, q))
    tight += g / G.length
    const lat = (p.x - cx) * uy - (p.y - cy) * ux
    across += (lat * lat) / G.length
  }
  across = Math.sqrt(across)
  let extra = 0
  const inG = new Set(G.map((p) => p.n))
  for (const p of field) {
    if (inG.has(p.n)) continue
    let g = Infinity
    for (const q of G) g = Math.min(g, gapOf(p, q))
    if (g <= GATE) extra += Math.exp(-g / NEAR_SCALE)
  }
  const d = Math.hypot(cx, cy)
  return {
    pins: G.map((p) => p.n).sort((a, b) => a - b),
    k: G.length,
    front: front.n,
    dFront: Math.hypot(front.x, front.y),
    d,
    x: [1, (d - 4) / 4, (G.length - 2) / 2, Math.min(tight / 0.15, 1.5), Math.min(across / 0.15, 1.5), sat(extra)],
  }
}

function rngOf(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Pins fall from `queue` onward: each fallen pin tips toward the throw and
 * knocks a standing pin near it with probability `chance(rel)`.
 * xs / ys indexed by pin number; `down` = Set of fallen pins (grows).
 */
export function chainFall(xs, ys, down, queue, chance, rng) {
  const FAR = GATE + PIN_SPACING
  while (queue.length) {
    const i = queue.shift()
    const [ux, uy] = direction(xs[i], ys[i])
    for (let j = 1; j <= 12; j++) {
      if (down.has(j) || xs[j] === undefined) continue
      const dx = xs[j] - xs[i]
      const dy = ys[j] - ys[i]
      if (dx > FAR || dx < -FAR || dy > FAR || dy < -FAR) continue
      const rel = relation(dx, dy, ux, uy)
      if (rel.gap > GATE) continue
      if (rng() < chance(rel)) {
        down.add(j)
        queue.push(j)
      }
    }
  }
}

/**
 * Stand-in for a k本狙い, by simulation with the physics values: when the stick
 * reaches the front pin it falls and the fall spreads (spreadPrior); when it
 * misses, a pin near the front pin may be hit (near miss) and spread from there.
 * Returns the three outcomes (success / zero / other) for each case:
 * { hit: [..], miss: [..] } — the start for a thrower with reach r is
 * r·hit + (1 − r)·miss (mixStart). Deterministic for a field and group.
 */
export function groupOutcomes(field, g, draws = STANDIN_DRAWS) {
  const xs = []
  const ys = []
  let seed = 0x811c9dc5
  for (const p of field) {
    xs[p.n] = p.x
    ys[p.n] = p.y
    seed = Math.imul(seed ^ Math.round(p.x * 100 + p.y * 1000 + p.n), 16777619)
  }
  for (const n of g.pins) seed = Math.imul(seed ^ n, 16777619)
  const rng = rngOf(seed)
  const ctx = targetContext(field, g.front)
  const hit = [0, 0, 0]
  const miss = [0, 0, 0]
  const prior = (rel) => rel.prior
  const cls = (count) => (count === g.k ? SUCCESS : count === 0 ? ZERO : OTHER)
  for (let i = 0; i < draws; i++) {
    const down = new Set([g.front])
    chainFall(xs, ys, down, [g.front], prior, rng)
    hit[cls(down.size)] += 1
    const md = new Set()
    for (const item of ctx.around) if (rng() < failPinStart(item, ctx, false)) md.add(item.n)
    chainFall(xs, ys, md, [...md], prior, rng)
    miss[cls(md.size)] += 1
  }
  return { hit: hit.map((v) => v / draws), miss: miss.map((v) => v / draws) }
}

/** The stand-in for a thrower who reaches the front pin with probability r. */
export function mixStart(out, r) {
  return [0, 1, 2].map((i) => r * out.hit[i] + (1 - r) * out.miss[i])
}

/**
 * Stand-in for "this pin fell" in a failed 一品狙い. With the start from the
 * stick geometry (startValues with geo): the chance the stick touched it, and
 * if the target fell, its fall too. Without: the collateral if the target
 * fell, a near miss if not.
 */
export function failPinStart(item, ctx, targetFell, start = null) {
  const d = start?.direct?.get(item.n)
  if (targetFell) return 1 - (1 - item.rel.prior) * (1 - (d?.fell ?? 0))
  if (start?.direct && start.notFellPossible) return Math.max(EPS, d?.notFell ?? 0)
  return item.centre < MISS_GATE ? NEAR_MISS / Math.max(1, ctx.nearCount) : EPS
}

// ---------- which model a player uses ----------
const key = (scope, kind, type) => `${scope}|${kind}|${type}`

/**
 * The models a player uses: a registered player (name) always their own (none
 * yet = the stand-in); a guest (no name) everyone's. How the fall spreads is
 * physics and shared by everyone.
 */
export function modelsFor(set, name) {
  const get = (kind, type) => {
    if (!set) return null
    if (name && kind !== 'spread') return set.models.get(key(name, kind, type)) ?? null
    return set.models.get(key('*', kind, type)) ?? null
  }
  return {
    single: (type) => get('single', type),
    multi: (type) => get('multi', type),
    failTarget: (type) => get('failTarget', type),
    failPin: (type) => get('failPin', type),
    spread: (type) => get('spread', type),
  }
}

// ---------- learning from records ----------
function ensure(set, scope, kind, type) {
  const k = key(scope, kind, type)
  let m = set.models.get(k)
  if (!m) {
    m = newModel(kind, scope, type)
    set.models.set(k, m)
  }
  return m
}

const BINS = 5
const emptyBins = () => Array.from({ length: BINS }, () => ({ n: 0, p: 0, y: 0 }))
function emptyEval() {
  return { n: 0, pos: 0, llModel: 0, llStart: 0, binsModel: emptyBins(), binsStart: emptyBins() }
}
function addBin(bins, p, y) {
  const b = bins[Math.min(BINS - 1, Math.floor(p * BINS))]
  b.n += 1
  b.p += p
  b.y += y
}
function score(set, kind, type, pModel, pStart, y) {
  const k = `${kind}|${type}`
  if (!set.eval.has(k)) set.eval.set(k, emptyEval())
  const e = set.eval.get(k)
  e.n += 1
  e.pos += y
  e.llModel -= Math.log(y ? clampP(pModel) : 1 - clampP(pModel))
  e.llStart -= Math.log(y ? clampP(pStart) : 1 - clampP(pStart))
  addBin(e.binsModel, pModel, y)
  addBin(e.binsStart, pStart, y)
}

// a 3-class sample: learn it in the player's model and everyone's, and score
// success and zero (each against the rest) with what was used before learning
function teach3(set, name, kind, type, starts, x, cls) {
  const all = ensure(set, '*', kind, type)
  const own = name ? ensure(set, name, kind, type) : null
  const used = modelsFor(set, name)[kind](type) ?? all
  const pm = predict3(used, starts, x)
  const ps = normStart(starts)
  score(set, kind + 'A', type, pm[SUCCESS], ps[SUCCESS], cls === SUCCESS ? 1 : 0)
  score(set, kind + 'Z', type, pm[ZERO], ps[ZERO], cls === ZERO ? 1 : 0)
  learn3(all, starts, x, cls)
  if (own) learn3(own, starts, x, cls)
}

// learn one sample in the player's model and everyone's; score what was used before learning
function teach(set, name, kind, type, start, x, y) {
  const all = ensure(set, '*', kind, type)
  const own = name && kind !== 'spread' ? ensure(set, name, kind, type) : null
  const used = modelsFor(set, name)[kind](type) ?? all
  score(set, kind, type, predict(used, start, x), clampP(start), y)
  learn(all, start, x, y)
  if (own) learn(own, start, x, y)
}

/**
 * Learn one throw record of player `name`. `reachOf(type, d)` is that player's
 * reach (from their skill table) — the start of the aimed-throw models.
 */
export function learnRecord(set, name, record, reachOf) {
  const field = record.fieldBefore
  if (!Array.isArray(field) || field.length < 2 || !Array.isArray(record.fallen)) return false
  const type = record.throwTypeName
  if (!type || type === GASHA || record.aimKind === 'break') return false
  const fallen = new Set(record.fallen)
  const aimed = record.aim?.pins ?? []
  let seed = null // the pin the stick met first: a source of the spread but not a sample

  if (record.aimKind === 'single' && aimed.length === 1) {
    const t = aimed[0]
    const ctx = targetContext(field, t)
    if (!ctx) return false
    seed = t
    for (const kind of ['single', 'failTarget', 'failPin']) decay(ensure(set, name, kind, type))
    ensure(set, name, 'single', type).throws += 1
    ensure(set, '*', 'single', type).throws += 1
    const start = startValues(ctx, reachOf(type, ctx.d), stickGeometry(field, t, type))
    const cls = fallen.size === 1 && fallen.has(t) ? SUCCESS : fallen.size === 0 ? ZERO : OTHER
    teach3(set, name, 'single', type, start.single, ctx.successX, cls)
    if (cls === OTHER) {
      const targetFell = fallen.has(t)
      teach(set, name, 'failTarget', type, start.failTarget, ctx.failTargetX, targetFell ? 1 : 0)
      for (const item of ctx.around) {
        teach(set, name, 'failPin', type, failPinStart(item, ctx, targetFell, start), failPinInputs(item.rel, targetFell), fallen.has(item.n) ? 1 : 0)
      }
    }
  } else if (record.aimKind === 'multi' && aimed.length >= 2) {
    const g = groupContext(field, aimed)
    if (!g) return false
    seed = g.front
    decay(ensure(set, name, 'multi', type))
    ensure(set, name, 'multi', type).throws += 1
    ensure(set, '*', 'multi', type).throws += 1
    const start = mixStart(groupOutcomes(field, g), reachOf(type, g.dFront))
    const cls = fallen.size === g.k ? SUCCESS : fallen.size === 0 ? ZERO : OTHER
    teach3(set, name, 'multi', type, start, g.x, cls)
  }

  // how the fall spreads: every pin near a fallen pin either fell or not, and it
  // stays up only if none of the fallen pins around it knocked it over
  // (noisy-OR, so a pin with three fallen neighbours is not counted three times).
  // The pin the stick met first is a source but not a sample.
  if (fallen.size >= 1) {
    const spreadModel = ensure(set, '*', 'spread', type)
    for (const pj of field) {
      if (pj.n === seed) continue
      const sources = []
      for (const i of fallen) {
        if (i === pj.n) continue
        const pi = field.find((p) => p.n === i)
        if (!pi) continue
        const [ux, uy] = direction(pi.x, pi.y)
        const rel = relation(pj.x - pi.x, pj.y - pi.y, ux, uy)
        if (rel.gap <= GATE) sources.push({ start: rel.prior, x: pinInputs(rel) })
      }
      if (!sources.length) continue
      const y = fallen.has(pj.n) ? 1 : 0
      const pStart = 1 - sources.reduce((k, s) => k * (1 - clampP(s.start)), 1)
      const pModel = learnAny(spreadModel, sources, y)
      score(set, 'spread', type, pModel, pStart, y)
    }
  }
  set.until = record.date > (set.until ?? '') ? record.date : set.until
  return true
}

/** An empty set, or a copy of an imported one to keep learning on. */
export function newModelSet(base = null) {
  const set = { models: new Map(), eval: new Map(), until: base?.until ?? null, baseUntil: base?.until ?? null, records: 0 }
  if (base) {
    for (const m of base.models.values()) {
      set.models.set(key(m.scope, m.kind, m.type), { ...m, w: Float64Array.from(m.w), D: Float64Array.from(m.D) })
    }
  }
  return set
}

/**
 * Build every model by replaying the records in date order (after the imported
 * base, if any). `players` = [{ name, records, reachOf }].
 */
export function buildModels(players, base = null) {
  const t0 = Date.now()
  const set = newModelSet(base)
  const all = []
  for (const p of players) for (const r of p.records ?? []) all.push({ p, r })
  all.sort((a, b) => (a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : 0))
  for (const { p, r } of all) {
    if (set.baseUntil && r.date <= set.baseUntil) continue
    if (learnRecord(set, p.name, r, p.reachOf)) set.records += 1
  }
  set.ms = Date.now() - t0
  return set
}

// ---------- CSV (models only) ----------
const MODEL_HEADER = ['kind', 'scope', 'throwType', 'dim', 'samples', 'throws', 'lambda', 'gamma', 'weights', 'precision', 'trainedUntil']

const esc = (v) => {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}
const num = (v) => Number(v.toPrecision(8))

export function modelsToCsv(set) {
  const lines = [MODEL_HEADER.join(',')]
  for (const m of set.models.values()) {
    lines.push(
      [m.kind, m.scope, m.type, m.dim, m.n, m.throws, m.lambda, num(m.gamma), [...m.w].map(num).join(' '), [...m.D].map(num).join(' '), set.until ?? '']
        .map(esc)
        .join(',')
    )
  }
  return lines.join('\n') + '\n'
}

function splitCsvLine(line) {
  const out = []
  let cur = ''
  let q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') q = false
      else cur += c
    } else if (c === '"') q = true
    else if (c === ',') {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out
}

/** Parse a models CSV into a base set (null when nothing usable is in it). */
export function parseModelsCsv(text) {
  const rows = text.split(/\r?\n/).filter((l) => l.trim())
  if (!rows.length || !rows[0].startsWith('kind,')) return null
  const set = { models: new Map(), until: null }
  for (const line of rows.slice(1)) {
    const [kind, scope, type, dim, samples, throws, lambda, gamma, weights, precision, until] = splitCsvLine(line)
    if (!FEATS[kind] || Number(dim) !== dimOf(kind)) continue // another kind of model (or an older file)
    const n = dimOf(kind)
    const w = weights.split(' ').map(Number)
    const D = precision.split(' ').map(Number)
    if (w.length !== n || D.length !== n * n || [...w, ...D].some((v) => !Number.isFinite(v))) continue
    set.models.set(key(scope, kind, type), {
      kind,
      scope,
      type,
      dim: n,
      feats: FEATS[kind],
      lambda: Number(lambda) || (CLASSES[kind] ? LAMBDA3 : LAMBDA),
      gamma: Number(gamma) || 1,
      w: Float64Array.from(w),
      D: Float64Array.from(D),
      n: Number(samples) || 0,
      throws: Number(throws) || 0,
    })
    if (until && (!set.until || until > set.until)) set.until = until
  }
  return set.models.size ? set : null
}

/**
 * Who uses their own models for a type: [{ name, single, multi }] with the
 * throws of each aim kind (their throws become candidates from SHOW_AT on).
 */
export function playersOf(set, type) {
  const by = new Map()
  for (const m of set.models.values()) {
    if ((m.kind !== 'single' && m.kind !== 'multi') || m.type !== type || m.scope === '*') continue
    if (!by.has(m.scope)) by.set(m.scope, { name: m.scope, single: 0, multi: 0 })
    by.get(m.scope)[m.kind] = m.throws
  }
  return [...by.values()].sort((a, b) => b.single + b.multi - (a.single + a.multi))
}

/** Model scorecard: per kind and throw type, learned model vs stand-in (scored before learning each sample). */
export function evaluation(set) {
  const out = []
  for (const [k, e] of set.eval) {
    const [kind, type] = k.split('|')
    out.push({
      kind,
      type,
      n: e.n,
      positives: e.pos,
      logLossModel: e.n ? e.llModel / e.n : 0,
      logLossStart: e.n ? e.llStart / e.n : 0,
      // calibration: samples grouped by what was predicted (5 bins of 20 %)
      model: e.binsModel.filter((b) => b.n).map((b) => ({ n: b.n, predicted: b.p / b.n, actual: b.y / b.n })),
      start: e.binsStart.filter((b) => b.n).map((b) => ({ n: b.n, predicted: b.p / b.n, actual: b.y / b.n })),
    })
  }
  return out
}
