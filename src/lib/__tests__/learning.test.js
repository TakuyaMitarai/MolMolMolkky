import { describe, it, expect } from 'vitest'
import {
  newModel,
  predict,
  learn,
  learnAny,
  predict3,
  learn3,
  groupContext,
  groupOutcomes,
  mixStart,
  buildModels,
  modelsFor,
  modelsToCsv,
  parseModelsCsv,
  evaluation,
  relation,
  pinInputs,
  SHOW_AT,
  targetContext,
  startValues,
  failPinStart,
} from '../learning.js'
import { initialField } from '../field.js'
import { stickGeometry } from '../physics.js'
import { mulberry32 } from '../strategy.js'

const sig = (z) => 1 / (1 + Math.exp(-z))
const logit = (p) => Math.log(p / (1 - p))

describe('one model', () => {
  it('says the starting value until it has learned something', () => {
    const m = newModel('spread', '*', '横投げ')
    expect(predict(m, 0.7, [1, 0, 0, 0, 0])).toBeCloseTo(0.7, 6)
    expect(predict(null, 0.3, [])).toBeCloseTo(0.3, 6)
    const m3 = newModel('single', '*', '横投げ')
    const p = predict3(m3, [0.5, 0.2, 0.3], [1, 0, 0, 0, 0])
    expect(p[0]).toBeCloseTo(0.5, 6)
    expect(p[1]).toBeCloseTo(0.2, 6)
    expect(p[2]).toBeCloseTo(0.3, 6)
  })

  it('learns three outcomes (success / zero / other) on top of the start', () => {
    const m = newModel('single', '*', '横投げ')
    const rng = mulberry32(9)
    // truth: far throws (x[1] = 1) miss more and succeed less than the start says
    for (let i = 0; i < 4000; i++) {
      const far = rng() < 0.5 ? 1 : 0
      const x = [1, far, 0, 0, 0]
      const truth = far ? [0.3, 0.4, 0.3] : [0.6, 0.1, 0.3]
      const u = rng()
      const cls = u < truth[0] ? 0 : u < truth[0] + truth[1] ? 1 : 2
      learn3(m, [0.5, 0.2, 0.3], x, cls)
    }
    const near = predict3(m, [0.5, 0.2, 0.3], [1, 0, 0, 0, 0])
    const far = predict3(m, [0.5, 0.2, 0.3], [1, 1, 0, 0, 0])
    expect(near[0]).toBeGreaterThan(0.55)
    expect(near[1]).toBeLessThan(0.15)
    expect(far[0]).toBeLessThan(0.36)
    expect(far[1]).toBeGreaterThan(0.34)
  })

  it('finds a correction on top of the start', () => {
    const m = newModel('spread', '*', '横投げ')
    const rng = mulberry32(3)
    for (let i = 0; i < 4000; i++) {
      const x = [1, rng(), 0, 0, 0]
      const start = 0.3
      const truth = sig(logit(start) + 2 * x[1] - 0.5)
      learn(m, start, x, rng() < truth ? 1 : 0)
    }
    expect(m.w[1]).toBeGreaterThan(1.5)
    expect(m.w[1]).toBeLessThan(2.5)
  })

  it('does not count a pin three times when three fallen pins are around it (noisy-OR)', () => {
    const m = newModel('spread', '*', '横投げ')
    const rng = mulberry32(5)
    const x = [1, 1, 0, 0, 0]
    for (let i = 0; i < 3000; i++) {
      const k = 1 + Math.floor(rng() * 3) // 1–3 fallen neighbours, each knocks it 20 %
      const fell = 1 - Math.pow(0.8, k) > rng() ? 1 : 0
      learnAny(m, Array.from({ length: k }, () => ({ start: 0.5, x })), fell)
    }
    expect(predict(m, 0.5, x)).toBeGreaterThan(0.14)
    expect(predict(m, 0.5, x)).toBeLessThan(0.26)
  })
})

// a tiny world: player A hits clean 90 % on lone pins, but a pin right in front of
// another (ahead in the throw) always takes it along; the physics start says 80 %
function world(throws) {
  const records = []
  const rng = mulberry32(11)
  for (let i = 0; i < throws; i++) {
    const crowded = i % 2 === 0
    const field = initialField().map((p) => ({ n: p.n, x: (p.n - 6.5) * 0.6, y: 5 }))
    if (crowded) field.find((p) => p.n === 8).x = field.find((p) => p.n === 7).x
    if (crowded) field.find((p) => p.n === 8).y = 5.08 // right behind 7, in the throw direction
    const reach = rng() < 0.9
    const fallen = reach ? (crowded ? [7, 8] : [7]) : []
    records.push({
      id: `r${i}`,
      date: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      throwTypeName: '横投げ',
      score: fallen.length === 1 ? 7 : fallen.length,
      isSuccessful: fallen.length === 1,
      distanceSource: 'coord',
      aimKind: 'single',
      aim: { pins: [7], x: field[6].x, y: 5 },
      fallen,
      fieldBefore: field,
    })
  }
  return records
}

describe('models from records', () => {
  const players = (records) => [{ name: 'A', records, reachOf: () => 0.9 }]

  it('learns that a crowded target rarely falls alone, and beats the start', () => {
    const set = buildModels(players(world(200)))
    const ev = evaluation(set).find((e) => e.kind === 'singleA' && e.type === '横投げ')
    expect(ev.n).toBe(200)
    expect(ev.logLossModel).toBeLessThan(ev.logLossStart)
    const spread = evaluation(set).find((e) => e.kind === 'spread')
    expect(spread.logLossModel).toBeLessThan(spread.logLossStart)
  })

  it('gives a registered player only their own models; everyone\'s are for guests', () => {
    const set = buildModels(players(world(5)))
    expect(modelsFor(set, 'A').single('横投げ')).toBe(set.models.get('A|single|横投げ')) // from the first throw
    expect(modelsFor(set, 'A').single('横投げ')).not.toBe(modelsFor(set, null).single('横投げ'))
    expect(modelsFor(set, null).single('横投げ')).toBe(set.models.get('*|single|横投げ'))
    expect(modelsFor(set, 'B').single('横投げ')).toBeNull() // never threw it: the stand-in
    expect(modelsFor(set, 'A').spread('横投げ')).toBe(modelsFor(set, null).spread('横投げ')) // physics: shared
    expect(SHOW_AT).toBe(50)
  })

  it('keeps the models in a CSV and learns on from them', () => {
    const records = world(60)
    const set = buildModels(players(records.slice(0, 40)))
    const csv = modelsToCsv(set)
    const base = parseModelsCsv(csv)
    expect(base.models.size).toBe(set.models.size)
    expect(base.until).toBe(records[39].date)
    const m0 = set.models.get('*|single|横投げ')
    const b0 = base.models.get('*|single|横投げ')
    expect([...b0.w].map((v) => v.toFixed(4))).toEqual([...m0.w].map((v) => v.toFixed(4)))
    // starting from the base, only the 20 newer throws are learned
    const more = buildModels(players(records), base)
    expect(more.records).toBe(20)
    expect(parseModelsCsv('name,foo\n1,2')).toBeNull()
    // an older file (success / failure models) has nothing usable now
    const old = 'kind,scope,throwType,dim,samples,throws,lambda,gamma,weights,precision,trainedUntil\nsuccess,*,横投げ,5,1,1,4,1,0 0 0 0 0,' + Array(25).fill(0).join(' ') + ',2026-01-01'
    expect(parseModelsCsv(old)).toBeNull()
  })

  it('learns k本狙い: a pin right behind the front pin falls with it', () => {
    // aim at 7 and 8; 8 stands right behind 7 in some throws (both fall when 7 is hit)
    // and 30 cm to the side in others (7 falls alone)
    const records = []
    const rng = mulberry32(21)
    for (let i = 0; i < 300; i++) {
      const behind = i % 2 === 0
      const field = initialField().map((p) => ({ n: p.n, x: (p.n - 6.5) * 0.6, y: 5 }))
      const f7 = field.find((p) => p.n === 7)
      const f8 = field.find((p) => p.n === 8)
      f8.x = behind ? f7.x : f7.x + 0.3
      f8.y = behind ? 5.08 : 5
      const hit = rng() < 0.85
      const fallen = hit ? (behind ? [7, 8] : [7]) : []
      records.push({
        id: `m${i}`,
        date: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
        throwTypeName: '横投げ',
        score: fallen.length === 1 ? 7 : fallen.length,
        isSuccessful: fallen.length === 2,
        distanceSource: 'coord',
        aimKind: 'multi',
        aim: { pins: [7, 8], x: f7.x, y: 5 },
        fallen,
        fieldBefore: field,
      })
    }
    const set = buildModels([{ name: 'A', records, reachOf: () => 0.85 }])
    const ev = evaluation(set).find((e) => e.kind === 'multiA')
    expect(ev.n).toBe(300)
    expect(ev.logLossModel).toBeLessThan(ev.logLossStart)
    const model = modelsFor(set, 'A').multi('横投げ')
    expect(model).toBe(set.models.get('A|multi|横投げ')) // 300 throws: their own
    const p = (r) => {
      const g = groupContext(r.fieldBefore, [7, 8])
      return predict3(model, mixStart(groupOutcomes(r.fieldBefore, g), 0.85), g.x)[0]
    }
    expect(p(records[0])).toBeGreaterThan(0.7) // 8 right behind 7: both fall
    expect(p(records[1])).toBeLessThan(0.2) // 8 to the side: 7 alone
  })

  it('describes an aimed group: front pin, how many, how tight', () => {
    const field = [
      { n: 1, x: 0, y: 4 },
      { n: 2, x: 0, y: 4.08 },
      { n: 3, x: 0.07, y: 4.04 },
      { n: 4, x: 1, y: 5 },
    ]
    const g = groupContext(field, [3, 2, 1])
    expect(g.pins).toEqual([1, 2, 3])
    expect(g.k).toBe(3)
    expect(g.front).toBe(1)
    expect(g.x).toHaveLength(6)
    expect(groupContext(field, [1])).toBeNull()
    const out = groupOutcomes(field, g)
    expect(out.hit[1]).toBe(0) // the front pin fell: never a zero
    expect(out.hit[0] + out.hit[1] + out.hit[2]).toBeCloseTo(1)
  })

  it('describes a pin by its offset turned to the throw', () => {
    const ahead = relation(0, 0.1, 0, 1)
    const behind = relation(0, -0.1, 0, 1)
    expect(ahead.cos).toBeCloseTo(1)
    expect(behind.cos).toBeCloseTo(-1)
    expect(ahead.prior).toBeGreaterThan(behind.prior)
    expect(pinInputs(ahead)).toHaveLength(5)
  })
})

describe('stand-in: the stick meeting the pins (1本狙い)', () => {
  // the cluster from a real game: 10 has 1 right in front of it and 2, 4, 6 around it
  const P = { 1: [0.013, 4.102], 10: [0.035, 4.158], 2: [-0.015, 4.191], 6: [0.101, 4.194], 4: [0.09, 4.136], 3: [-0.196, 4.227], 5: [-0.226, 4.177],
    7: [-1.2, 6.2], 8: [1.1, 6.0], 9: [0.4, 7.2], 11: [0.6, 8.5], 12: [-0.3, 5.5] }
  const field = Object.entries(P).map(([n, [x, y]]) => ({ n: +n, x, y }))
  const start = (n, type, r = 0.9) => startValues(targetContext(field, n), r, stickGeometry(field, n, type))

  it('a pin buried in a cluster is almost never taken alone', () => {
    for (const type of ['横投げ', '縦投げ', '高弾道飛ばし']) {
      const [clean, , other] = start(10, type).single
      expect(clean).toBeLessThan(0.02)
      expect(other).toBeGreaterThan(0.95)
    }
  })

  it('an isolated pin: only the target or nothing, as often as the reach says', () => {
    const [clean, zero, other] = start(12, '横投げ', 0.8).single
    expect(clean).toBeCloseTo(0.8, 2)
    expect(zero).toBeCloseTo(0.2, 2)
    expect(other).toBeLessThan(0.001)
  })

  it('a pin with another right in front: the narrow 縦投げ can slip past it, the wide 横投げ cannot', () => {
    // 3 stands just behind and right of 5 (as seen from the thrower)
    expect(start(3, '横投げ').single[0]).toBeLessThan(0.02)
    expect(start(3, '縦投げ').single[0]).toBeGreaterThan(0.3)
  })

  it('pins far in front are flown over', () => {
    const f = [{ n: 1, x: 0, y: 4 }, { n: 2, x: 0, y: 3.5 }]
    const geo = stickGeometry(f, 1, '横投げ')
    expect(startValues(targetContext(f, 1), 0.8, geo).single[0]).toBeCloseTo(0.8, 2)
  })

  it('when a pin in front is hit, it is that pin that falls in the "other" draw', () => {
    const s = start(10, '横投げ')
    const ctx = targetContext(field, 10)
    const front = ctx.around.find((i) => i.n === 1)
    const far = ctx.around.find((i) => i.n === 5)
    expect(failPinStart(front, ctx, false, s)).toBeGreaterThan(0.8)
    expect(failPinStart(far, ctx, false, s)).toBeLessThan(0.2)
  })
})
