// Learned models for the strategy (the method in §8 of the requirements).
// Plain JavaScript: small logistic regressions that run in the browser.
//
// Every model starts from a physics / stand-in value (the "start") and learns a
// correction from the records:   p = σ(logit(start) + w·x)
// With no records w = 0, so a model says exactly what the stand-in says.
//
// Models, one per throw type (and per person once they have 20 一品狙い of it):
//   success     一品狙い: did only the aimed pin fall?                person / everyone
//   failTarget  一品狙い that failed: did the aimed pin fall?         person / everyone
//   failPin     一品狙い that failed: did this other pin fall?        person / everyone
//   spread      a pin fell: did the fall reach this pin near it?     everyone
//               (learned from every throw where something fell, ガシャ aside —
//               the times it did not spread count as much as the times it did)
// Inputs come from the field before the throw: the distance to the target and,
// for every other pin, its offset from the target turned to the throw
// direction (how close, how much ahead, how much to the side).
//
// Learning, one Newton step per sample with a running precision matrix:
//   D ← γ·D + p(1−p)·x·xᵀ           data part; γ < 1 forgets old throws
//   w ← w + (λI + D)⁻¹ · (y − p)·x    λ keeps w near 0 (the start) while data is short
// Rebuilding from the records replays them in date order with the same steps.
// Most pins never fall, so pins far from the action are left out of the
// samples and the models are judged by calibration and log loss, not accuracy.

import { PIN_SPACING } from './field.js'
import { RELEASE_REF, spreadPrior } from './physics.js'
import { GASHA } from './throwTypes.js'

export const SWITCH_AT = 20 // 一品狙い of a type before a person gets their own model
const HALF_LIFE = 100 // person models: a throw 100 throws ago counts half
const LAMBDA = 4 // prior strength (toward the stand-in)
export const GATE = 0.45 // m between pin edges: farther pins are not modelled
export const MISS_GATE = 0.6 // m between centres: where a near miss can land
const NEAR_SCALE = 0.08 // m
const NEAR_MISS = 0.45 // stand-in: a miss knocks one pin within MISS_GATE

const DIMS = { success: 5, failTarget: 4, failPin: 10, spread: 5 }
export const MODEL_KINDS = Object.keys(DIMS)

const EPS = 0.002
const clampP = (p) => Math.min(1 - EPS, Math.max(EPS, p))
export const logit = (p) => {
  const q = clampP(p)
  return Math.log(q / (1 - q))
}
export const sigmoid = (z) => 1 / (1 + Math.exp(-z))

// ---------- one model ----------
export function newModel(kind, scope, type) {
  const dim = DIMS[kind]
  return {
    kind,
    scope, // '*' = everyone, otherwise the player's name
    type,
    dim,
    lambda: LAMBDA,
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
  return {
    n,
    d,
    ux,
    uy,
    around,
    nearCount,
    collateral: 1 - keep,
    successX: [1, (d - 4) / 2, sumNear, sumAhead, sumSide],
    failTargetX: [1, (d - 4) / 2, sumNear, sumAhead],
  }
}

/** Starting values (the stand-in) for a 一品狙い at a target, given the player's reach. */
export function startValues(ctx, reach) {
  const clean = reach * (1 - ctx.collateral)
  const failTarget = clean < 1 ? (reach * ctx.collateral) / (1 - clean) : 0
  return { success: clean, failTarget }
}

/** Stand-in for "this pin fell" in a failed 一品狙い: collateral if the target fell, a near miss if not. */
export function failPinStart(item, ctx, targetFell) {
  if (targetFell) return item.rel.prior
  return item.centre < MISS_GATE ? NEAR_MISS / Math.max(1, ctx.nearCount) : EPS
}

// ---------- which model a player uses ----------
const key = (scope, kind, type) => `${scope}|${kind}|${type}`

/** The models a player uses: their own once they have 20 一品狙い of a type, otherwise everyone's. */
export function modelsFor(set, name) {
  const get = (kind, type) => {
    if (!set) return null
    if (name && kind !== 'spread') {
      const own = set.models.get(key(name, 'success', type))
      if (own && own.throws >= SWITCH_AT) return set.models.get(key(name, kind, type)) ?? null
    }
    return set.models.get(key('*', kind, type)) ?? null
  }
  return {
    success: (type) => get('success', type),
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
 * reach (from their skill table) — the start of the 一品狙い models.
 */
export function learnRecord(set, name, record, reachOf) {
  const field = record.fieldBefore
  if (!Array.isArray(field) || field.length < 2 || !Array.isArray(record.fallen)) return false
  const type = record.throwTypeName
  if (!type || type === GASHA || record.aimKind === 'break') return false
  const fallen = new Set(record.fallen)

  if (record.aimKind === 'single' && record.aim?.pins?.length === 1) {
    const t = record.aim.pins[0]
    const ctx = targetContext(field, t)
    if (!ctx) return false
    for (const kind of ['success', 'failTarget', 'failPin']) {
      decay(ensure(set, name, kind, type))
    }
    ensure(set, name, 'success', type).throws += 1
    ensure(set, '*', 'success', type).throws += 1
    const start = startValues(ctx, reachOf(type, ctx.d))
    const success = !!record.isSuccessful
    teach(set, name, 'success', type, start.success, ctx.successX, success ? 1 : 0)
    if (!success) {
      const targetFell = fallen.has(t)
      teach(set, name, 'failTarget', type, start.failTarget, ctx.failTargetX, targetFell ? 1 : 0)
      for (const item of ctx.around) {
        teach(set, name, 'failPin', type, failPinStart(item, ctx, targetFell), failPinInputs(item.rel, targetFell), fallen.has(item.n) ? 1 : 0)
      }
    }
  }

  // how the fall spreads: every pin near a fallen pin either fell or not, and it
  // stays up only if none of the fallen pins around it knocked it over
  // (noisy-OR, so a pin with three fallen neighbours is not counted three times).
  // The aimed pin was hit by the stick, so it is a source but not a sample.
  if (fallen.size >= 1) {
    const seed = record.aimKind === 'single' ? record.aim?.pins?.[0] : null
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
    if (!DIMS[kind] || Number(dim) !== DIMS[kind]) continue
    const w = weights.split(' ').map(Number)
    const D = precision.split(' ').map(Number)
    if (w.length !== DIMS[kind] || D.length !== DIMS[kind] ** 2 || [...w, ...D].some((v) => !Number.isFinite(v))) continue
    set.models.set(key(scope, kind, type), {
      kind,
      scope,
      type,
      dim: DIMS[kind],
      lambda: Number(lambda) || LAMBDA,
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

/** Who uses their own model for a type: [{ name, throws, own }] (everyone with 一品狙い of it). */
export function playersOf(set, type) {
  const out = []
  for (const m of set.models.values()) {
    if (m.kind !== 'success' || m.type !== type || m.scope === '*') continue
    out.push({ name: m.scope, throws: m.throws, own: m.throws >= SWITCH_AT })
  }
  return out.sort((a, b) => b.throws - a.throws)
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
