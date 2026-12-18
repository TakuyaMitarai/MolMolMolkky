import { describe, it, expect } from 'vitest'
import {
  newModel,
  predict,
  learn,
  learnAny,
  buildModels,
  modelsFor,
  modelsToCsv,
  parseModelsCsv,
  evaluation,
  relation,
  pinInputs,
  SWITCH_AT,
} from '../learning.js'
import { initialField } from '../field.js'
import { mulberry32 } from '../strategy.js'

const sig = (z) => 1 / (1 + Math.exp(-z))
const logit = (p) => Math.log(p / (1 - p))

describe('one model', () => {
  it('says the starting value until it has learned something', () => {
    const m = newModel('success', '*', '横投げ')
    expect(predict(m, 0.7, [1, 0, 0, 0, 0])).toBeCloseTo(0.7, 6)
    expect(predict(null, 0.3, [])).toBeCloseTo(0.3, 6)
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
    const ev = evaluation(set).find((e) => e.kind === 'success' && e.type === '横投げ')
    expect(ev.n).toBe(200)
    expect(ev.logLossModel).toBeLessThan(ev.logLossStart)
    const spread = evaluation(set).find((e) => e.kind === 'spread')
    expect(spread.logLossModel).toBeLessThan(spread.logLossStart)
  })

  it('switches a player to their own model after 20 一品狙い of a type', () => {
    const few = buildModels(players(world(SWITCH_AT - 1)))
    expect(modelsFor(few, 'A').success('横投げ')).toBe(modelsFor(few, null).success('横投げ'))
    const enough = buildModels(players(world(SWITCH_AT)))
    expect(modelsFor(enough, 'A').success('横投げ')).not.toBe(modelsFor(enough, null).success('横投げ'))
    expect(modelsFor(enough, 'A').spread('横投げ')).toBe(modelsFor(enough, null).spread('横投げ')) // shared by everyone
  })

  it('keeps the models in a CSV and learns on from them', () => {
    const records = world(60)
    const set = buildModels(players(records.slice(0, 40)))
    const csv = modelsToCsv(set)
    const base = parseModelsCsv(csv)
    expect(base.models.size).toBe(set.models.size)
    expect(base.until).toBe(records[39].date)
    const m0 = set.models.get('*|success|横投げ')
    const b0 = base.models.get('*|success|横投げ')
    expect([...b0.w].map((v) => v.toFixed(4))).toEqual([...m0.w].map((v) => v.toFixed(4)))
    // starting from the base, only the 20 newer throws are learned
    const more = buildModels(players(records), base)
    expect(more.records).toBe(20)
    expect(parseModelsCsv('name,foo\n1,2')).toBeNull()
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
