import { describe, it, expect } from 'vitest'
import {
  initialField,
  pinOf,
  throwDistance,
  aimTarget,
  slidePin,
  placePin,
  PIN_DIAMETER,
  buildMoves,
  coordRecordFields,
  distanceBin,
  clusters,
  moveOf,
} from '../field.js'
import { serializeCsv, parseCsv } from '../csv.js'
import { createUser, createThrowRecord, createTeam, createPlayer, createGameRecord } from '../models.js'
import { recordScore, undoLastThrow, resetForNextGame } from '../gameEngine.js'

describe('field geometry', () => {
  it('lays out the 12 pins in the rack, front row 4 m from the thrower', () => {
    const f = initialField()
    expect(f.map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(pinOf(f, 1).y).toBe(4)
    expect(pinOf(f, 2).y).toBe(4)
    expect(pinOf(f, 1).x).toBeLessThan(0) // 1 is left of 2, as on the score keys
    expect(pinOf(f, 9).y).toBeGreaterThan(pinOf(f, 10).y)
    expect(pinOf(f, 10).x).toBe(0)
  })

  it('measures distance between two points from the throwing position (0, 0)', () => {
    expect(throwDistance({ x: 3, y: 4 })).toBe(5)
    expect(throwDistance({ x: 0, y: 6.04 })).toBe(6)
    const aim = aimTarget(initialField(), [3, 10, 4])
    expect(aim.pins).toEqual([3, 4, 10])
    expect(aim.x).toBe(0)
  })

  it('drags a pin smoothly (to the mm, no grid) and never through or onto another pin', () => {
    const f = [
      { n: 1, x: 0, y: 5 },
      { n: 2, x: 0, y: 5.5 }, // right in the way
      { n: 3, x: 2, y: 2 },
    ]
    // open ground: exactly where it was dropped, to the mm
    expect(slidePin(f, 3, { x: 2.4321, y: 2.1234 })).toEqual({ x: 2.432, y: 2.123 })
    // straight through 2: it slides around it and still gets to the other side
    const p = slidePin(f, 1, { x: 0.01, y: 6 })
    expect(Math.hypot(p.x - 0.01, p.y - 6)).toBeLessThan(0.01)
    // dropped onto 2: it stops touching 2, one diameter (59 mm) away
    const q = slidePin(f, 1, { x: 0, y: 5.5 })
    expect(Math.hypot(q.x - 0, q.y - 5.5)).toBeCloseTo(PIN_DIAMETER, 3)
    expect(q.y).toBeLessThan(5.5) // on the near side, not jumped across
    // a tap on top of 2 puts 1 right next to it
    const t = placePin(f, 1, { x: 0.001, y: 5.5 })
    expect(Math.hypot(t.x, t.y - 5.5)).toBeGreaterThanOrEqual(PIN_DIAMETER - 0.001)
    expect(PIN_DIAMETER).toBe(0.059)
  })

  it('splits a move into along / across the throw', () => {
    const m = moveOf({ x: 0, y: 4 }, { x: 0.5, y: 6 })
    expect(m.along).toBe(2)
    expect(m.lateral).toBe(0.5)
  })

  it('records every fallen pin and every pushed one', () => {
    const before = initialField()
    const after = before.map((p) => ({ ...p }))
    pinOf(after, 9).y = 5.6
    pinOf(after, 5).x = -0.3
    const moves = buildMoves(before, after, [9, 7]) // 7 fell in place
    expect(moves.map((m) => [m.n, m.kind])).toEqual([
      [5, 'pushed'],
      [7, 'fallen'],
      [9, 'fallen'],
    ])
    expect(moves.find((m) => m.n === 7).distance).toBe(0)
  })

  it('builds a coordinate record: one pin = the score, success = the aim fell', () => {
    const before = initialField()
    const after = before.map((p) => ({ ...p }))
    pinOf(after, 9).y = 5.6
    const ok = coordRecordFields({ before, after, aimPins: [9], fallen: [9], score: 9, throwTypeName: '横投げ' })
    expect(ok.isSuccessful).toBe(true)
    expect(ok.distanceSource).toBe('coord')
    expect(ok.distance).toBe(4.2)
    const miss = coordRecordFields({ before, after, aimPins: [9], fallen: [], score: 0, throwTypeName: '横投げ' })
    expect(miss.isSuccessful).toBe(false)
    const other = coordRecordFields({ before, after, aimPins: [12], fallen: [9], score: 9, throwTypeName: '横投げ' })
    expect(other.isSuccessful).toBe(false)
  })

  it('buckets distances to whole metres for the 4–12 m chart', () => {
    expect(distanceBin(4.3)).toBe(4)
    expect(distanceBin(3.6)).toBe(4)
    expect(distanceBin(7.5)).toBe(8)
    expect(distanceBin(13.2)).toBe(12)
    expect(distanceBin(6)).toBe(6)
  })

  it('finds the rack as one group', () => {
    expect(clusters(initialField())).toHaveLength(1)
  })
})

describe('CSV with coordinates', () => {
  it('round-trips aim, fallen pins and moves; old rows stay manual', () => {
    const before = initialField()
    const after = before.map((p) => ({ ...p }))
    pinOf(after, 9).y = 5.6
    pinOf(after, 5).x = -0.3
    const u = createUser('山田')
    u.throwRecords.push(createThrowRecord({ throwTypeName: '横投げ', distance: 6, score: 3, isSuccessful: true }))
    u.throwRecords.push(
      createThrowRecord({
        throwTypeName: '縦投げ',
        score: 9,
        ...coordRecordFields({ before, after, aimPins: [9], fallen: [9], score: 9, throwTypeName: '縦投げ' }),
      })
    )
    const [back] = parseCsv(serializeCsv([u]))
    const [manual, coord] = back.throwRecords
    expect(manual.distanceSource).toBeUndefined()
    expect(manual.distance).toBe(6)
    expect(coord.distanceSource).toBe('coord')
    expect(coord.aim).toEqual({ pins: [9], x: pinOf(before, 9).x, y: pinOf(before, 9).y })
    expect(coord.fallen).toEqual([9])
    expect(coord.moves.map((m) => [m.n, m.kind])).toEqual([
      [5, 'pushed'],
      [9, 'fallen'],
    ])
    expect(coord.moves[1].to).toEqual({ x: pinOf(after, 9).x, y: 5.6 })
  })

  it('keeps a miss (nothing fell) and a k本狙い through CSV', () => {
    const before = initialField()
    const u = createUser('山田')
    u.throwRecords.push(
      createThrowRecord({
        throwTypeName: '横投げ',
        score: 0,
        ...coordRecordFields({ before, after: before, aimPins: [5, 11], fallen: [], score: 0, throwTypeName: '横投げ', aimKind: 'multi' }),
        fieldBefore: before,
      })
    )
    const [back] = parseCsv(serializeCsv([u]))
    const [miss] = back.throwRecords
    expect(miss.fallen).toEqual([])
    expect(miss.aimKind).toBe('multi')
    expect(miss.aim.pins).toEqual([5, 11])
    expect(miss.isSuccessful).toBe(false)
  })
})

describe('engine keeps the map in step', () => {
  function game() {
    const a = createTeam('A', [createPlayer('a')])
    const b = createTeam('B', [createPlayer('b')])
    const g = createGameRecord([a, b])
    g.field = initialField()
    return g
  }

  it('undo puts the pins back where they were before the throw', () => {
    const g0 = game()
    const before = g0.field
    const { game: g1 } = recordScore(g0, 9)
    const turn = g1.teams[0].turnHistory.at(-1)
    turn.fieldBefore = before
    g1.field = before.map((p) => (p.n === 9 ? { ...p, y: 5.6 } : p))
    const { game: g2 } = undoLastThrow(g1)
    expect(pinOf(g2.field, 9).y).toBe(pinOf(before, 9).y)
  })

  it('the next game starts without a map (the screen sets up the rack)', () => {
    const g = resetForNextGame(game())
    expect(g.field).toBeNull()
  })
})
