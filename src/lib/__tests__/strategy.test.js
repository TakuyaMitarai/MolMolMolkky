import { describe, it, expect } from 'vitest'
import { initialField, pinOf } from '../field.js'
import { buildSkill, defaultHitRate, skillsForGame, targetFell } from '../skill.js'
import { recommend, throwOnce, mulberry32, candidateActions, candidateTypes, distinctTargets } from '../strategy.js'
import { LOW_FLY, HIGH_FLY } from '../throwTypes.js'
import { createTeam, createPlayer, createGameRecord, createThrowRecord, createUser } from '../models.js'

function spread() {
  // pins well apart: n at x = (n - 6.5) * 0.5, all 5 m away
  return initialField().map((p) => ({ n: p.n, x: (p.n - 6.5) * 0.5, y: 5 }))
}

function duel(scoreA, scoreB) {
  const a = createTeam('A', [createPlayer('a')])
  const b = createTeam('B', [createPlayer('b')])
  a.currentGameScore = scoreA
  b.currentGameScore = scoreB
  return createGameRecord([a, b])
}

describe('skill model', () => {
  it('falls back to the default curve without data and shrinks small samples', () => {
    const none = buildSkill([])
    expect(none.hitRate('横投げ', 4)).toBeCloseTo(defaultHitRate(4), 5)
    const good = buildSkill(
      Array.from({ length: 30 }, () =>
        createThrowRecord({ throwTypeName: '横投げ', distance: 8, score: 5, isSuccessful: true })
      )
    )
    expect(good.hitRate('横投げ', 8)).toBeGreaterThan(defaultHitRate(8) + 0.2)
    expect(good.preferredType).toBe('横投げ')
  })

  it('learns how far fallen pins travel from coordinate records', () => {
    const recs = Array.from({ length: 20 }, () =>
      createThrowRecord({
        throwTypeName: LOW_FLY,
        distance: 5,
        score: 9,
        moves: [{ n: 9, kind: 'fallen', from: { x: 0, y: 5 }, to: { x: 0, y: 8 }, distance: 3, along: 3, lateral: 0 }],
      })
    )
    expect(buildSkill(recs).move(LOW_FLY).along).toBeGreaterThan(2.5)
  })

  it('counts a 一品狙い that brought down others as a hit (the aimed pin fell), though not a success', () => {
    const multi = createThrowRecord({
      throwTypeName: '横投げ',
      distance: 4,
      score: 2,
      isSuccessful: false,
      distanceSource: 'coord',
      aim: { pins: [5], x: 0, y: 4 },
      fallen: [5, 6],
    })
    const other = { ...multi, aim: { pins: [12], x: 0, y: 4 }, fallen: [7], score: 7 }
    expect(targetFell(multi)).toBe(true)
    expect(targetFell(other)).toBe(false)
    expect(targetFell({ isSuccessful: true })).toBe(true) // older record without coordinates
    const sk = buildSkill(Array.from({ length: 30 }, () => ({ ...multi })))
    expect(sk.hitRate('横投げ', 4)).toBeGreaterThan(0.9)
  })

  it('rates a type the player never threw by their own level, not by everyone else’s', () => {
    const everyone = buildSkill(
      Array.from({ length: 60 }, (_, i) => createThrowRecord({ throwTypeName: i % 2 ? '横投げ' : HIGH_FLY, distance: 5, score: 5, isSuccessful: true }))
    )
    const weak = buildSkill(
      Array.from({ length: 40 }, (_, i) => createThrowRecord({ throwTypeName: '横投げ', distance: 5, score: 5, isSuccessful: i % 2 === 0 })),
      everyone
    )
    expect(weak.hitRate('横投げ', 5)).toBeLessThan(0.7)
    expect(weak.hitRate(HIGH_FLY, 5)).toBeLessThan(weak.hitRate('横投げ', 5) + 0.05)
  })

  it('gives guests the average player', () => {
    const u = createUser('山田')
    const g = createGameRecord([
      createTeam('A', [createPlayer('山田', { isRegistered: true, user: u })]),
      createTeam('B', [createPlayer('ゲスト')]),
    ])
    const { average, byPlayer } = skillsForGame(g, [u])
    expect(byPlayer.get(g.teams[1].players[0].id)).toBe(average)
  })
})

describe('simulation rules', () => {
  it('over 50 goes back to 25, exactly 50 wins', () => {
    const s = {
      xs: new Float64Array(13),
      ys: new Float64Array(13).fill(4),
      scores: [45, 0],
      misses: [0, 0],
      out: [false, false],
    }
    const sure = { hitRate: () => 1, move: () => ({ along: 0.5, alongSd: 0, lateralSd: 0 }), gashaMean: 3 }
    for (let n = 1; n <= 12; n++) s.xs[n] = n * 2 // far apart: no collateral
    const r1 = throwOnce(s, 0, { kind: 'single', pins: [5], type: '横投げ' }, sure, mulberry32(1))
    expect(r1.won).toBe(true)
    s.scores[0] = 45
    throwOnce(s, 0, { kind: 'single', pins: [9], type: '横投げ' }, sure, mulberry32(2))
    expect(s.scores[0]).toBe(25)
  })
})

describe('recommend', () => {
  const sk = buildSkill([])
  const skillOf = () => sk

  it('puts the finishing pin first when one throw can win', () => {
    const g = duel(41, 45)
    const res = recommend({ game: g, field: spread(), skillOf, trials: 300 })
    expect(res[0].action.pins).toEqual([9])
    expect(res[0].reason.kind).toBe('上がり')
    expect(res.every((r, i) => i === 0 || r.winProb <= res[i - 1].winProb)).toBe(true)
  })

  it('sees the threat: knocking away the opponent’s finishing pin', () => {
    // we need 30 (no finish), opponent needs 7: pin 7 alone near us
    const field = spread()
    const g = duel(20, 43)
    const res = recommend({ game: g, field, skillOf, trials: 300 })
    const seven = (type) => res.find((r) => r.action.kind === 'single' && r.action.pins[0] === 7 && r.action.type === type)
    expect(seven('横投げ').oppAfter).toBeLessThan(seven('横投げ').oppBefore)
    // knocking it far away (低弾道飛ばし) cuts the opponent's chance more
    expect(seven(LOW_FLY).oppAfter).toBeLessThan(seven('横投げ').oppAfter)
    expect(seven(LOW_FLY).reason.kind).toBe('飛ばし')
  })

  it('tries both 飛ばし, but a 低弾道飛ばし only where a lane is clear', () => {
    expect(candidateTypes(sk)).toEqual(['横投げ', LOW_FLY, HIGH_FLY])
    const rack = candidateActions(initialField(), sk)
    expect(rack.some((a) => a.type === LOW_FLY)).toBe(false) // every pin is boxed in at the start
    expect(rack.filter((a) => a.type === HIGH_FLY)).toHaveLength(12) // a high one needs no lane
    const open = candidateActions(spread(), sk)
    expect(open.filter((a) => a.type === LOW_FLY)).toHaveLength(12)
  })

  it('lists different targets, preferring the usual throw when types are within noise', () => {
    const r = (pins, type, winProb, typeRank) => ({ action: { kind: 'single', pins, type }, winProb, typeRank })
    const top = distinctTargets([r([8], HIGH_FLY, 0.3, 2), r([8], '横投げ', 0.28, 0), r([5], '横投げ', 0.25, 0), r([5], LOW_FLY, 0.2, 1), r([3], HIGH_FLY, 0.4, 2), r([3], '横投げ', 0.3, 0)])
    expect(top.map((c) => `${c.action.pins[0]}${c.action.type}`)).toEqual([`3${HIGH_FLY}`, '8横投げ', '5横投げ'])
  })

  it('is stable for the same state and offers a ガシャ for the rack', () => {
    const g = duel(0, 0)
    const a = recommend({ game: g, field: initialField(), skillOf, trials: 100 })
    const b = recommend({ game: g, field: initialField(), skillOf, trials: 100 })
    expect(a.map((r) => r.winProb)).toEqual(b.map((r) => r.winProb))
    expect(a.some((r) => r.action.kind === 'cluster')).toBe(true)
    expect(pinOf(initialField(), 1)).toBeTruthy()
  })
})
