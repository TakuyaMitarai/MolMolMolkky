import { describe, it, expect } from 'vitest'
import { initialField, pinOf } from '../field.js'
import { buildSkill, defaultReach, skillsForGame, targetFell } from '../skill.js'
import { throwOnce, mulberry32, candidateActions, candidateTypes, distinctTargets, makeState, singleChances, actionLabel } from '../strategy.js'
import { recommend, createSearch } from '../mcts.js'
import { quickThrow, quickActions } from '../lookahead.js'
import { buildFlights } from '../flight.js'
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
  it('falls back to the default curve without data, and reaches less the farther the pin', () => {
    const none = buildSkill([])
    expect(none.reach('横投げ', 4)).toBeCloseTo(defaultReach('横投げ', 4), 5)
    const good = buildSkill(
      Array.from({ length: 30 }, () =>
        createThrowRecord({ throwTypeName: '横投げ', distance: 8, score: 5, isSuccessful: true })
      )
    )
    expect(good.reach('横投げ', 8)).toBeGreaterThan(defaultReach('横投げ', 8) + 0.1)
    expect(good.preferredType).toBe('横投げ')
    // even a player who never missed reaches a far pin less often than a near one
    expect(good.reach('横投げ', 4)).toBeGreaterThan(good.reach('横投げ', 7))
    expect(good.reach('横投げ', 7)).toBeGreaterThan(good.reach('横投げ', 8))
  })

  it('does not read short throws at crowded pins as a worse aim', () => {
    // every throw at 4 m went at a pin with another right in front of it (hard to take alone),
    // every throw at 7 m at a lone pin; both were missed as often as the board explains
    const rack = (n) => [
      { n, x: 0, y: 4.1 },
      { n: n === 1 ? 2 : 1, x: 0.01, y: 4.04 }, // right in front
      ...Array.from({ length: 10 }, (_, i) => ({ n: i + 3, x: 3 + i, y: 9 })),
    ]
    const near = Array.from({ length: 40 }, (_, i) =>
      createThrowRecord({ throwTypeName: '横投げ', distance: 4.1, score: i < 2 ? 1 : 2, isSuccessful: i < 2, distanceSource: 'coord', aim: { pins: [1], x: 0, y: 4.1 }, fieldBefore: rack(1) })
    )
    const far = Array.from({ length: 40 }, (_, i) =>
      createThrowRecord({ throwTypeName: '横投げ', distance: 7, score: i < 30 ? 1 : 0, isSuccessful: i < 30 })
    )
    const sk = buildSkill([...near, ...far])
    expect(sk.reach('横投げ', 4.1)).toBeGreaterThan(sk.reach('横投げ', 7))
    expect(sk.reach('横投げ', 4.1)).toBeGreaterThan(0.85)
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

  it('counts only a clean single as a hit: a 一品狙い that brought down others is a miss', () => {
    const multi = createThrowRecord({
      throwTypeName: '横投げ',
      distance: 4,
      score: 2,
      isSuccessful: false,
      distanceSource: 'coord',
      aim: { pins: [5], x: 0, y: 4 },
      fallen: [5, 6],
    })
    expect(targetFell(multi)).toBe(true) // the pin did fall…
    const sk = buildSkill(Array.from({ length: 30 }, () => ({ ...multi })))
    expect(sk.reach('横投げ', 4)).toBeLessThan(0.75) // …but it is not a hit (30 misses pull it down)
    const clean = { ...multi, score: 5, fallen: [5], isSuccessful: true }
    expect(buildSkill(Array.from({ length: 30 }, () => ({ ...clean }))).reach('横投げ', 4)).toBeGreaterThan(0.9)
  })

  it('rates a type the player never threw by their own level, not by everyone else’s', () => {
    const everyone = buildSkill(
      Array.from({ length: 60 }, (_, i) => createThrowRecord({ throwTypeName: i % 2 ? '横投げ' : HIGH_FLY, distance: 5, score: 5, isSuccessful: true }))
    )
    const weak = buildSkill(
      Array.from({ length: 40 }, (_, i) => createThrowRecord({ throwTypeName: '横投げ', distance: 5, score: 5, isSuccessful: i % 2 === 0 })),
      everyone
    )
    expect(weak.reach('横投げ', 5)).toBeLessThan(0.8) // half of them hit: reach ≈ 0.5 ÷ 0.85, pulled toward everyone
    expect(weak.reach(HIGH_FLY, 5)).toBeLessThan(weak.reach('横投げ', 5) + 0.05)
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
    const sure = { reach: () => 1, move: () => ({ along: 0.5, alongSd: 0, lateralSd: 0 }), gashaMean: 3 }
    for (let n = 1; n <= 12; n++) s.xs[n] = n * 2 // far apart: no collateral
    const r1 = throwOnce(s, 0, { kind: 'single', pins: [5], type: '横投げ' }, sure, mulberry32(1))
    expect(r1.won).toBe(true)
    s.scores[0] = 45
    throwOnce(s, 0, { kind: 'single', pins: [9], type: '横投げ' }, sure, mulberry32(2))
    expect(s.scores[0]).toBe(25)
  })

  it('lands a fallen pin by the recorded moves of its type, never on top of another pin', () => {
    // every recorded 横投げ hit sent the pin 2 m on and 0.5 m to the right
    const recs = Array.from({ length: 300 }, () => ({
      throwTypeName: '横投げ',
      aimKind: 'single',
      aim: { pins: [9], x: 0, y: 5 },
      fallen: [9],
      moves: [{ n: 9, kind: 'fallen', along: 2, lateral: 0.5, from: { x: 0, y: 5 }, to: { x: 0.5, y: 7 } }],
    }))
    const flights = buildFlights([{ throwTypeName: [], throwRecords: recs }])
    expect(flights.count('横投げ', 'hit')).toBe(300)
    const sure = { reach: () => 1, move: () => ({ along: 0.5, alongSd: 0, lateralSd: 0 }), flights }
    const land = (extra = []) => {
      const s = { xs: new Float64Array(13), ys: new Float64Array(13), scores: [0, 0], misses: [0, 0], out: [false, false] }
      for (let n = 1; n <= 12; n++) {
        s.xs[n] = n * 3 - 30
        s.ys[n] = 9
      }
      s.xs[9] = 0.205 // straight ahead of the middle of the release range
      s.ys[9] = 5
      for (const [n, x, y] of extra) {
        s.xs[n] = x
        s.ys[n] = y
      }
      throwOnce(s, 0, { kind: 'single', pins: [9], type: '横投げ' }, sure, mulberry32(3))
      return s
    }
    let ys = 0
    let xs = 0
    const runs = 40
    for (let i = 0; i < runs; i++) {
      const s = land()
      ys += s.ys[9]
      xs += s.xs[9]
    }
    // most draws come from the records (300 of them against a stand-in weight of 15)
    expect(ys / runs).toBeGreaterThan(6.5)
    expect(xs / runs).toBeGreaterThan(0.205 + 0.3) // to the right of a throw going up the y axis is +x
    // a pin standing where 9 lands: 9 is stood up one pin's width away from it
    const s = land([[1, 0.205, 7]])
    expect(Math.hypot(s.xs[9] - s.xs[1], s.ys[9] - s.ys[1])).toBeGreaterThanOrEqual(0.0599)
  })
})

describe('recommend', () => {
  const sk = buildSkill([])
  const skillOf = () => sk

  it('puts the finishing pin first when one throw can win', () => {
    const g = duel(41, 45)
    const res = recommend({ game: g, field: spread(), skillOf, iterations: 300, minData: 0 })
    expect(res[0].action.pins).toEqual([9])
    expect(res[0].reason.kind).toBe('上がり')
    const searched = res.filter((r) => r.searched)
    expect(searched.every((r, i) => i === 0 || r.winProb <= searched[i - 1].winProb)).toBe(true)
    expect(res.findIndex((r) => !r.searched)).toBeGreaterThanOrEqual(searched.length) // the tried ones come first
  })

  it('sees the threat: knocking away the opponent’s finishing pin', () => {
    // we need 30 (no finish), opponent needs 7: pin 7 alone near us
    const field = spread()
    const g = duel(20, 43)
    const res = recommend({ game: g, field, skillOf, iterations: 300, minData: 0 })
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
    expect(rack.filter((a) => a.type === HIGH_FLY && a.kind === 'single')).toHaveLength(12) // a high one needs no lane
    const open = candidateActions(spread(), sk)
    expect(open.filter((a) => a.type === LOW_FLY)).toHaveLength(12)
    expect(open.some((a) => a.kind === 'multi')).toBe(false) // nothing within 20 cm of anything
  })

  it('judges a crowded pin harder to hit alone than a lone one at the same distance', () => {
    const lone = spread().map((p) => (p.n === 9 ? { n: 9, x: 0, y: 5 } : { ...p, y: p.y + 3 }))
    const crowded = lone.map((p) => (p.n === 10 ? { n: 10, x: 0, y: 5.07 } : p)) // 10 right behind 9
    const g = duel(20, 20)
    const r = (field) => singleChances(makeState(g, field), 9, '横投げ', sk)
    expect(r(crowded).clean).toBeLessThan(r(lone).clean - 0.2)
    expect(r(crowded).collateral).toBeGreaterThan(0.5)
  })

  it('drops a throw type used in under 1 % of everyone’s throws, once enough are recorded', () => {
    const usage = { counts: new Map([['横投げ', 400], [LOW_FLY, 60], [HIGH_FLY, 3]]), total: 463 }
    expect(candidateTypes(sk, usage)).toEqual(['横投げ', LOW_FLY])
    expect(candidateTypes(sk, { ...usage, total: 100 })).toEqual(['横投げ', LOW_FLY, HIGH_FLY]) // too few yet
  })

  it('lists different targets, preferring the usual throw when types are within noise', () => {
    const r = (pins, type, winProb, typeRank) => ({ action: { kind: 'single', pins, type }, winProb, typeRank })
    const top = distinctTargets([r([8], HIGH_FLY, 0.3, 2), r([8], '横投げ', 0.28, 0), r([5], '横投げ', 0.25, 0), r([5], LOW_FLY, 0.2, 1), r([3], HIGH_FLY, 0.4, 2), r([3], '横投げ', 0.3, 0)])
    expect(top.map((c) => `${c.action.pins[0]}${c.action.type}`)).toEqual([`3${HIGH_FLY}`, '8横投げ', '5横投げ'])
  })

  it('is stable for the same state and offers 複数ピン throws where pins stand close', () => {
    const g = duel(0, 0)
    const a = recommend({ game: g, field: initialField(), skillOf, iterations: 100, minData: 0 })
    const b = recommend({ game: g, field: initialField(), skillOf, iterations: 100, minData: 0 })
    expect(a.map((r) => r.winProb)).toEqual(b.map((r) => r.winProb))
    const multi = a.filter((r) => r.action.kind === 'multi')
    expect(multi.length).toBeGreaterThan(0)
    expect(Math.max(...multi.map((r) => r.expCount))).toBeGreaterThan(2) // the fall spreads in the rack
    expect(pinOf(initialField(), 1)).toBeTruthy()
  })

  it('aims at k pins: exactly k fall more often when the back pin stands right behind the front one', () => {
    // two pins at 5 m; 10 right behind 9, or 10 cm to its side
    const far = spread().map((p) => ({ ...p, y: p.y + 4 }))
    const behind = far.map((p) => (p.n === 9 ? { n: 9, x: 0, y: 5 } : p.n === 10 ? { n: 10, x: 0, y: 5.07 } : p))
    const beside = far.map((p) => (p.n === 9 ? { n: 9, x: 0, y: 5 } : p.n === 10 ? { n: 10, x: 0.16, y: 5 } : p))
    const g = duel(48, 20) // 2 points to win: 2 pins win
    const two = (field) =>
      recommend({ game: g, field, skillOf, iterations: 200, minData: 0 }).find((c) => c.action.kind === 'multi' && c.action.pins.join() === '9,10')
    const a = two(behind)
    const b = two(beside)
    expect(a.pHit).toBeGreaterThan(b.pHit + 0.2)
    expect(a.outcome.success + a.outcome.other + a.outcome.zero).toBeCloseTo(1)
    expect(a.reason.kind).toBe('上がり')
    expect(a.reason.text).toMatch(/ちょうど2本\d+%・それ以外\d+%・0点\d+%/)
  })

  it('searches a tree to the end of the game, the same way every time, and stops once the best is clear', () => {
    const g = duel(49, 49) // only 1 wins now; anything else goes back to 25 and the other side needs 1 too
    const a = createSearch({ game: g, field: spread(), skillOf, iterations: 6000, minData: 0 })
    while (!a.done) a.step(500)
    const b = createSearch({ game: g, field: spread(), skillOf, iterations: 6000, minData: 0 })
    while (!b.done) b.step(250) // a different step size changes nothing
    expect(a.iterations).toBe(b.iterations)
    expect(a.results().map((r) => r.winProb)).toEqual(b.results().map((r) => r.winProb))
    expect(a.clear).toBe(true) // the finish was clear before the end
    expect(a.iterations).toBeLessThan(6000)
    const top = a.results()[0]
    expect(top.action.pins).toEqual([1])
    expect(top.visits).toBeGreaterThan(a.iterations / 4)
  })

  // the board and scores of a real report: 32–32, a pack of ten, 9 and 12 apart.
  // 12 leaves 6 points, but 6 stands in the pack, touching 4 and 7: the opponent
  // takes 9 and then 9 again long before that finishes.
  it('knows that a finishing pin stuck in the pack is not a finish', () => {
    const P = { 1: [-0.0292, 4], 2: [0.0302, 4], 3: [-0.0585, 4.0504], 4: [0.0595, 4.0504], 5: [-0.0877, 4.1018], 6: [0.0887, 4.1018],
      7: [0.0595, 4.1532], 8: [0.1331, 4.5212], 9: [-0.5454, 4.5927], 10: [0, 4.0504], 11: [-0.0292, 4.1018], 12: [0.3347, 4.2298] }
    const field = Object.entries(P).map(([n, [x, y]]) => ({ n: +n, x, y }))
    const g = duel(32, 32)
    const res = recommend({ game: g, field, skillOf, iterations: 3000, minData: 0 })
    const win = (n) => res.find((r) => r.action.kind === 'single' && r.action.pins[0] === n && r.action.type === '横投げ').winProb
    expect(win(9)).toBeGreaterThan(0.6)
    expect(win(12)).toBeLessThan(0.4)
    // the quick look already prefers 9 (and then 9 again)
    const s = makeState(g, field)
    expect(quickThrow(s, 0, sk, skillOf, 1).pins).toEqual([9])
    // needing 6 with 6 stuck, "exactly 6 pins from the pack" is a choice too
    s.scores[0] = 44
    expect(quickActions(s, 0, sk, skillOf, 1).some((a) => a.action.kind === 'pack' && a.action.k === 6)).toBe(true)
  })

  it('gives the three targets on the screen enough tries', () => {
    const search = createSearch({ game: duel(30, 30), field: spread(), skillOf, iterations: 3000, minData: 0 })
    while (!search.done) search.step(500)
    for (const r of distinctTargets(search.results(), 3)) expect(r.visits).toBeGreaterThanOrEqual(300)
  })

  it('keeps what it knows about far pins when others move, with the same numbers', () => {
    const s = makeState(duel(20, 20), initialField())
    for (let n = 1; n <= 12; n++) singleChances(s, n, '横投げ', sk)
    const rng = mulberry32(5)
    for (let k = 0; k < 6; k++) {
      throwOnce(s, 0, { kind: 'single', pins: [1 + ((k * 5) % 12)], type: '横投げ' }, sk, rng)
      s.out[0] = false
      const field = []
      for (let n = 1; n <= 12; n++) field.push({ n, x: s.xs[n], y: s.ys[n] })
      const fresh = makeState(duel(20, 20), field)
      for (let n = 1; n <= 12; n++) expect(singleChances(s, n, '横投げ', sk).clean).toBe(singleChances(fresh, n, '横投げ', sk).clean)
    }
  })

  it('leaves out every throw whose model has fewer than 50 records', () => {
    const g = duel(30, 20)
    const set = { models: new Map() }
    // the player has 60 横投げ 1本狙い in their own model, 10 縦投げ, nothing else
    set.models.set('a|single|横投げ', { throws: 60, n: 60, w: new Float64Array(10), D: new Float64Array(100), feats: 5, dim: 10, lambda: 10, gamma: 1 })
    set.models.set('a|single|縦投げ', { throws: 10, n: 10, w: new Float64Array(10), D: new Float64Array(100), feats: 5, dim: 10, lambda: 10, gamma: 1 })
    const sk = buildSkill([])
    sk.learned = { single: (t) => set.models.get(`a|single|${t}`) ?? null, multi: () => null, failTarget: () => null, failPin: () => null, spread: () => null }
    const search = createSearch({ game: g, field: spread(), skillOf: () => sk, iterations: 200 })
    while (!search.done) search.step(100)
    const res = search.results()
    expect(res.length).toBeGreaterThan(0)
    expect(res.every((r) => r.action.type === '横投げ' && r.action.kind === 'single')).toBe(true)
    expect(res[0].dataCount).toBe(60)
    expect(search.excluded).toBeGreaterThan(0)
    // no type with 50 records: nothing is suggested
    const none = createSearch({ game: g, field: spread(), skillOf: () => buildSkill([]), iterations: 200 })
    expect(none.done).toBe(true)
    expect(none.results()).toEqual([])
    expect(none.excluded).toBeGreaterThan(0)
  })

  it('never offers a k本狙い that would go over 50', () => {
    const g = duel(47, 20) // needs 3
    const res = recommend({ game: g, field: initialField(), skillOf, iterations: 20, minData: 0 })
    const multi = res.filter((r) => r.action.kind === 'multi')
    expect(multi.length).toBeGreaterThan(0)
    expect(Math.max(...multi.map((r) => r.action.pins.length))).toBeLessThanOrEqual(3)
  })
})

describe('a 1本狙い that wins mostly by knocking several pins is not suggested', () => {
  const sk = buildSkill([])
  const skillOf = () => sk
  // a tight cluster (1 and 2 in front, 10 and 4 behind them, 6 behind 4) and the rest apart
  const P = { 1: [-0.03, 4.0], 2: [0.029, 4.0], 10: [0, 4.051], 4: [0.059, 4.051], 6: [0.088, 4.102], 5: [-0.224, 4.177], 3: [-0.196, 4.22],
    11: [-1.26, 5.7], 7: [-0.64, 5.44], 8: [0.31, 5.75], 9: [0.59, 4.95], 12: [1.61, 5.05] }
  const field = Object.entries(P).map(([n, [x, y]]) => ({ n: +n, x, y }))
  const singles = (res, n) => res.filter((r) => r.action.kind === 'single' && r.action.pins[0] === n)

  it('pins inside the cluster are left out; the cluster is suggested as k本狙い', () => {
    const search = createSearch({ game: duel(23, 24), field, skillOf, iterations: 1500, minData: 0 })
    while (!search.done) search.step(500)
    const res = search.results()
    for (const n of [10, 4]) expect(singles(res, n)).toEqual([])
    expect(search.hidden).toBeGreaterThan(0)
    expect(res.some((r) => r.action.kind === 'multi')).toBe(true)
    expect(res.every((r) => r.action.kind === 'multi' || r.winFrom.single >= r.winFrom.spread)).toBe(true)
  })

  it('an isolated pin that finishes the game stays, labelled 単狙い', () => {
    const res = recommend({ game: duel(38, 30), field, skillOf, iterations: 1500, minData: 0 })
    const twelve = singles(res, 12).find((r) => r.action.type === '横投げ')
    expect(twelve).toBeTruthy()
    expect(twelve.winFrom.single).toBeGreaterThan(twelve.winFrom.spread)
    expect(actionLabel(twelve.action)).toBe('12番単狙い')
  })
})
