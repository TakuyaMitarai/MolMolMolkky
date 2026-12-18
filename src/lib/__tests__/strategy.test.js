import { describe, it, expect } from 'vitest'
import { initialField, pinOf } from '../field.js'
import { buildSkill, defaultHitRate, skillsForGame } from '../skill.js'
import { recommend, throwOnce, mulberry32 } from '../strategy.js'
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
        throwTypeName: '飛ばし',
        distance: 5,
        score: 9,
        moves: [{ n: 9, kind: 'fallen', from: { x: 0, y: 5 }, to: { x: 0, y: 8 }, distance: 3, along: 3, lateral: 0 }],
      })
    )
    expect(buildSkill(recs).move('飛ばし').along).toBeGreaterThan(2.5)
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
    // knocking it far away (飛ばし) cuts the opponent's chance more
    expect(seven('飛ばし').oppAfter).toBeLessThan(seven('横投げ').oppAfter)
    expect(seven('飛ばし').reason.kind).toBe('飛ばし')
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
