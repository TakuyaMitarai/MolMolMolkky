import { describe, it, expect } from 'vitest'
import { coordSuccess, laneBlockers, lowFlyRelease, canLowFly, initialField, clampToField } from '../field.js'
import { normalizeRecord, ensureThrowTypes, migrateGame, migrateAll } from '../migrate.js'
import { parseCsv, serializeCsv } from '../csv.js'
import { createThrowType, createTeam, createPlayer, createGameRecord, createTurnRecord } from '../models.js'
import { LOW_FLY, HIGH_FLY } from '../throwTypes.js'
import { bySize } from '../gameStats.js'

describe('success of a throw', () => {
  const ok = (aimPins, fallen, throwTypeName = '横投げ') =>
    coordSuccess({ aimPins, fallen, score: fallen.length === 1 ? fallen[0] : fallen.length, throwTypeName })

  it('one pin: a success only when it is the aimed one', () => {
    expect(ok([7], [7])).toBe(true)
    expect(ok([12], [7])).toBe(false) // aimed at 12, only 7 fell
  })
  it('一品狙い with other pins down is a failure, even when the aimed pin fell', () => {
    expect(ok([5], [5, 6])).toBe(false)
    expect(ok([5], [6, 11])).toBe(false)
  })
  it('a miss is a failure; ガシャ is a 12本狙い: a success only when all 12 fell', () => {
    const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    expect(ok([3], [])).toBe(false)
    expect(coordSuccess({ aimPins: all, fallen: all, score: 12, throwTypeName: 'ガシャ', aimKind: 'break' })).toBe(true)
    expect(coordSuccess({ aimPins: all, fallen: [3, 4, 10], score: 3, throwTypeName: 'ガシャ', aimKind: 'break' })).toBe(false)
    expect(coordSuccess({ aimPins: all, fallen: [], score: 0, throwTypeName: 'ガシャ', aimKind: 'break' })).toBe(false)
  })

  it('counts ガシャ with the 複数ピン狙い by size, as the 12本狙い', () => {
    const recs = [
      { throwTypeName: 'ガシャ', aimKind: 'break', fallen: Array.from({ length: 12 }, (_, i) => i + 1), isSuccessful: true },
      { throwTypeName: 'ガシャ', score: 7, isSuccessful: false }, // a manual ガシャ
      { throwTypeName: '横投げ', aimKind: 'multi', aim: { pins: [2, 3] }, fallen: [2, 3], isSuccessful: true },
      { throwTypeName: '横投げ', aimKind: 'single', aim: { pins: [2] }, fallen: [2], isSuccessful: true },
    ]
    const rows = bySize(recs)
    expect(rows.find((r) => r.k === 12)).toMatchObject({ total: 2, success: 1, rate: 50 })
    expect(rows.find((r) => r.k === 2)).toMatchObject({ total: 1, success: 1 })
    expect(rows.reduce((n, r) => n + r.total, 0)).toBe(3) // the 1本狙い is not here
  })
  it('k本狙い: a success when exactly k pins fell (any k pins: k points)', () => {
    const multi = (aimPins, fallen) => coordSuccess({ aimPins, fallen, score: fallen.length, throwTypeName: '横投げ', aimKind: 'multi' })
    expect(multi([2, 3, 5], [2, 3, 5])).toBe(true)
    expect(multi([2, 3, 5], [2, 3, 11])).toBe(true)
    expect(multi([2, 3, 5], [2, 3])).toBe(false)
    expect(multi([2, 3, 5], [2, 3, 5, 6])).toBe(false)
    expect(multi([2, 3, 5], [])).toBe(false)
    expect(multi([], [2, 3])).toBe(false) // older 複数ピン records: no aim, no success
  })
})

describe('低弾道飛ばし lane (28 cm wide, 20 m long, stick centre released at x = -6…+47 cm)', () => {
  const field = (...pins) => pins.map(([n, x, y]) => ({ n, x, y }))

  it('is clear for a pin with nothing in front', () => {
    const f = field([9, 0, 5], [1, 2, 9])
    expect(canLowFly(f, 9)).toBe(true)
    expect(lowFlyRelease(f, 9)).toBe(0.47) // the right end comes first
  })
  it('is blocked by a pin standing just in front of the target', () => {
    expect(canLowFly(field([9, 0, 5], [1, 0, 4.5]), 9)).toBe(false)
    // 2 m in front: from the right end of the release range the lane passes it
    expect(laneBlockers(field([9, 0, 5], [1, 0, 3]), 9, 0.47)).toEqual([])
  })
  it('measures 14 cm to the edge of the pin in the way (17 cm to its centre)', () => {
    expect(canLowFly(field([9, 0, 5], [1, 0.15, 5]), 9)).toBe(false) // edge 12 cm from the line
    expect(canLowFly(field([9, 0, 5], [1, 0.18, 5]), 9)).toBe(true) // edge 15 cm from the line
  })
  it('counts pins beside and behind the target, on to 20 m', () => {
    expect(canLowFly(field([9, 0, 5], [1, 0.1, 5]), 9)).toBe(false)
    expect(canLowFly(field([9, 0, 5], [1, 0, 5.12]), 9)).toBe(false)
    expect(canLowFly(field([9, 0, 5], [1, 0, 5.5]), 9)).toBe(false) // 50 cm behind, in every lane
    expect(laneBlockers(field([9, 0, 5], [1, 0, 12]), 9, -0.06)).toEqual([1]) // far behind, on this lane
    expect(canLowFly(field([9, 0, 5], [1, 0, 12]), 9)).toBe(true) // …but another release point clears it
    expect(laneBlockers(field([9, 0, 5], [1, 0, 21]), 9, -0.06)).toEqual([]) // past 20 m
  })
  it('uses another release point when only the right side is blocked', () => {
    const f = field([9, 0, 5], [1, 0.2, 2.5])
    expect(laneBlockers(f, 9, 0.47)).toEqual([1])
    const x0 = lowFlyRelease(f, 9)
    expect(x0).not.toBeNull()
    expect(x0).toBeLessThan(0.47)
    expect(x0).toBeGreaterThanOrEqual(-0.06)
  })
  it('leaves no lane in the starting rack', () => {
    const rack = initialField()
    expect(rack.some((p) => canLowFly(rack, p.n))).toBe(false)
  })
})

describe('field limits', () => {
  it('keeps pins within 15 m ahead and 15 m to each side', () => {
    expect(clampToField({ x: 20, y: 18 })).toEqual({ x: 15, y: 15 })
    expect(clampToField({ x: -16, y: -1 })).toEqual({ x: -15, y: 0 })
  })
})

describe('older data', () => {
  it('renames 飛ばし to 低弾道飛ばし and re-checks coordinate records', () => {
    const multi = {
      throwTypeName: '飛ばし',
      score: 2,
      isSuccessful: true,
      distanceSource: 'coord',
      aim: { pins: [5], x: 0, y: 4 },
      fallen: [5, 6],
    }
    expect(normalizeRecord(multi)).toBe(true)
    expect(multi.throwTypeName).toBe(LOW_FLY)
    expect(multi.isSuccessful).toBe(false)
    const manual = { throwTypeName: '横投げ', score: 3, isSuccessful: true, distance: 5 }
    expect(normalizeRecord(manual)).toBe(false)
    expect(manual.isSuccessful).toBe(true) // a hand-entered record keeps what was chosen
  })

  it('turns the type list into 低弾道飛ばし (same id) followed by 高弾道飛ばし', () => {
    const old = ['横投げ', '縦投げ', '飛ばし', 'バック', 'ガシャ', 'ふわ投げ'].map((n) => createThrowType(n, { isDefault: true }))
    const { list, changed } = ensureThrowTypes(old)
    expect(changed).toBe(true)
    expect(list.map((t) => t.name)).toEqual(['横投げ', '縦投げ', LOW_FLY, HIGH_FLY, 'バック', 'ガシャ', 'ふわ投げ'])
    expect(list[2].id).toBe(old[2].id)
    expect(ensureThrowTypes(list).changed).toBe(false)
  })

  it('keeps a game’s turn details in step with the records', () => {
    const team = createTeam('A', [createPlayer('a')])
    const turn = createTurnRecord({ playerName: 'a', playerIndex: 0, score: 2 })
    turn.throwRecordId = 'r1'
    turn.details = { throwTypeName: '飛ばし', distance: 4, isSuccessful: true, notes: null }
    team.turnHistory.push(turn)
    const game = createGameRecord([team])
    const rec = { id: 'r1', throwTypeName: '飛ばし', score: 2, isSuccessful: true, distanceSource: 'coord', aim: { pins: [5], x: 0, y: 4 }, fallen: [5, 6] }
    expect(migrateAll({ users: [{ throwRecords: [rec] }], currentGame: game, gameHistory: [] })).toBe(true)
    expect(turn.details).toMatchObject({ throwTypeName: LOW_FLY, isSuccessful: false })
    expect(migrateGame(game, new Map([['r1', rec]]))).toBe(false)
  })

  it('re-checks ガシャ once as a 12本狙い (schema 3), coordinate and manual records alike', () => {
    const coord = { id: 'g1', throwTypeName: 'ガシャ', score: 6, isSuccessful: true, distanceSource: 'coord', aimKind: 'break', aim: { pins: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], x: 0, y: 4 }, fallen: [1, 2, 3, 4, 5, 6] }
    const manual = { id: 'g2', throwTypeName: 'ガシャ', score: 12, isSuccessful: false }
    expect(migrateAll({ users: [{ throwRecords: [coord, manual] }] }, 2)).toBe(true)
    expect(coord.isSuccessful).toBe(false)
    expect(manual.isSuccessful).toBe(true)
  })

  it('leaves later hand edits alone once the data is up to date', () => {
    const rec = { id: 'r2', throwTypeName: '横投げ', score: 2, isSuccessful: true, distanceSource: 'coord', aim: { pins: [5], x: 0, y: 4 }, fallen: [5, 6] }
    expect(migrateAll({ users: [{ throwRecords: [rec] }] }, 3)).toBe(false)
    expect(rec.isSuccessful).toBe(true)
  })

  it('copies the field before a throw onto its record, and keeps it through CSV', () => {
    const team = createTeam('A', [createPlayer('a')])
    const turn = createTurnRecord({ playerName: 'a', playerIndex: 0, score: 7 })
    turn.throwRecordId = 'r3'
    turn.fieldBefore = initialField()
    team.turnHistory.push(turn)
    const rec = { id: 'r3', date: '2026-12-18T00:00:00.000Z', throwTypeName: '横投げ', distance: 4, score: 7, isSuccessful: true, notes: null }
    expect(migrateAll({ users: [{ throwRecords: [rec] }], currentGame: createGameRecord([team]) }, 3)).toBe(true)
    expect(rec.fieldBefore).toHaveLength(12)
    const back = parseCsv(serializeCsv([{ name: '山田', registrationDate: '2026-01-01T00:00:00.000Z', throwRecords: [rec] }]))
    expect(back[0].throwRecords[0].fieldBefore).toEqual(initialField())
  })

  it('reads 飛ばし in an older CSV as 低弾道飛ばし', () => {
    const csv = 'name,registrationDate,recordDate,throwTypeName,distance,score,isSuccessful,notes\n' +
      '山田,2026-01-01T00:00:00.000Z,2026-01-02T00:00:00.000Z,飛ばし,6,8,true,\n'
    expect(parseCsv(csv)[0].throwRecords[0].throwTypeName).toBe(LOW_FLY)
  })
})
