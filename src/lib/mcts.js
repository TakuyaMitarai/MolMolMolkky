// Strategy search for the demo: Monte Carlo tree search (MCTS), every game
// played out until a team reaches exactly 50 or is the last one standing.
//
// The tree
//   decision node   a thrower (a team) chooses a throw
//   chance node     that throw was made; what happens is drawn from the models
//                   (lib/strategy.js throwOnce: which pins fall, where they land).
//                   The branches are told apart by the points it scored and by
//                   whether each team's finishing pin stands free, half free or
//                   stuck (signature). Pin positions still differ from one visit
//                   to the next (open loop).
//   choices         looked up anew at every visit, for the field as it is then
//                   (lib/lookahead.js quickActions: the best DEEP_K by the state
//                   they leave), so a pin that is free this time is a choice this
//                   time, whatever the first visit looked like
//   values          every node keeps the wins of every team; each thrower always
//                   takes the best throw for their own team (max^n)
//
// One iteration (all seeded: the same field, scores and iteration count give
// the same answer on every device)
//   1. selection   from the root, each thrower takes the throw with the best
//                  PUCT score: its value + C · prior · √N / (1 + n). At the root
//                  the value is its win rate so far; below it is the quick look
//                  at this very field, corrected by how the tries of that throw
//                  ended compared with their quick looks.
//                  At the root a candidate is tried at least √(2 · prior · N)
//                  times, and from FOCUS_FROM on the best three targets — the
//                  ones the screen shows — get FOCUS_SHARE of the tries each: a win rate
//                  from a few dozen tries is noisy, and too high, because the
//                  opponent's good replies have not been found yet.
//   2. expansion   the first time a branch is reached, a node is added
//   3. play-out    from there everyone takes the best throw by the quick look
//                  until someone reaches exactly 50 — over 50 goes back to 25,
//                  three misses in a row and the team is out
//   4. backup      the winner's win is added to every node on the way
// It runs up to DEFAULT_ITERATIONS, and stops early (checked every 500) once the
// best three targets have their tries and the best one is ahead of every other
// target by 3 standard errors (other types at the same target may stay close).
//
// Candidates: only throws whose model has at least SHOW_AT (50) throws of data
// — the thrower's own model, or everyone's for a guest (`minData`; the tests
// pass 0). The rest are left out; with none left there is no suggestion.
//
// The prior at the root: every candidate (1本狙い at each pin and type, k本狙い at
// the best groups) is first played FIRST_DRAWS times for one throw only (the
// same random numbers for every candidate): how often it succeeds / scores
// nothing, and the state it leaves, valued by lookahead.js evaluate. The prior
// is a softmax of that.
//
// Pure functions: no Vue, no store. Runs in a Web Worker in the app
// (src/workers/search.worker.js) and directly in the tests.

import {
  TARGET,
  makeState,
  cloneState,
  throwOnce,
  nextTeam,
  activeCount,
  finishChance,
  seedOf,
  candidateActions,
  candidateTypes,
  pruneGroups,
  packGroup,
  distinctTargets,
  singleChances,
  multiChances,
  mulberry32,
  reasonFor,
} from './strategy.js'
import { evaluate, finishOf, quickActions, quickThrow } from './lookahead.js'
import { SHOW_AT } from './learning.js'

export const DEFAULT_ITERATIONS = 15000 // at most; it stops sooner once the best throw is clear
const CHECK_EVERY = 500
const FOCUS = 3 // targets the screen shows…
const FOCUS_FROM = 1000 // …known well enough to pick them from here on
const FOCUS_EVERY = 250 // picked again this often
const FOCUS_SHARE = 2 / 15 // of all the tries for each of them (2,000 of 15,000)
const C_PUCT = 1.3 // at the root
const C_DEEP = 0.6 // below it (the quick look already tells good throws from bad)
const FPU = 0.06 // an untried root throw is valued a little under its parent
const LOOK_WEIGHT = 3 // below the root: the quick look counts like this many tries
const PRIOR_TEMP = 0.06 // softmax temperature of the priors below the root
const ROOT_TEMP = 0.15 // flatter at the root: every candidate should get a fair look
const FORCED_K = 2 // root: a candidate gets at least √(K · prior · N) tries (forced play-outs)
const DEEP_K = 8 // throws considered at a node below the root
const FIRST_DRAWS = 120 // one-throw draws per root candidate (prior and the outcome line)
const PLAYOUT_CAP = 150 // throws before a play-out is shared out instead of finished
const MIN_VISITS = 12 // a root throw tried fewer times than this is shown as a rough value
const CLEAR_SE = 3 // stop early when the best is ahead of every other by 3 standard errors

const seedFor = (seed0, i, salt) => (seed0 + Math.imul(i + 1, 0x9e3779b1) + salt) >>> 0

function softmax(values, temp) {
  const m = Math.max(...values)
  const e = values.map((v) => Math.exp((v - m) / temp))
  const t = e.reduce((a, b) => a + b, 0)
  return e.map((v) => v / t)
}

function lastStanding(s) {
  for (let i = 0; i < s.out.length; i++) if (!s.out[i]) return i
  return -1
}

// What the first throw did, for where a candidate's wins come from:
//   single  only the aimed pin (k本狙い: exactly k)   spread  two pins or more
//   stray   one other pin                              zero    nothing
function firstClass(action, fallen) {
  if (!fallen.length) return 'zero'
  if (action.kind === 'multi' && fallen.length === action.pins.length) return 'single'
  if (fallen.length >= 2) return 'spread'
  return action.kind !== 'multi' && fallen[0] === action.pins[0] ? 'single' : 'stray'
}
const emptyBy = () => ({ single: 0, spread: 0, stray: 0, zero: 0 })

// A 1本狙い whose wins come mostly from knocking two pins or more is not a
// 1本狙い at heart: it is left out of the candidates (a throw meant to knock
// several pins is suggested as a k本狙い, with its own model). Decided by where
// the wins come from, not by the throw's own chances: a rare clean hit that
// wins keeps the 1本狙い in. With no wins either way, by the chances.
function spreadsForWins(by, outcome) {
  if (by.single > 0 || by.spread > 0) return by.spread > by.single
  return outcome.spread > outcome.success
}

const newChance = (teams) => ({ N: 0, W: new Float64Array(teams), diff: 0, kids: new Map() })
const newNode = (teams) => ({ N: 0, W: new Float64Array(teams), children: new Map() })
const keyOf = (a) => (a.kind === 'single' ? a.pins[0] : 100 + a.k)

/** The best throws of a node for the field as it is now, best first, with priors. */
function choices(s, t, skill, skillOf) {
  const list = quickActions(s, t, skill, skillOf, nextTeam(s, t))
  list.sort((a, b) => b.v - a.v)
  if (list.length > DEEP_K) list.length = DEEP_K
  const prior = softmax(
    list.map((x) => x.v),
    PRIOR_TEMP
  )
  for (let i = 0; i < list.length; i++) list[i].prior = prior[i]
  return list
}

/**
 * What tells the branches after a throw apart: its points, and how free each
 * team's finishing pin stands (0 stuck, 1 half, 2 free; 3 = no finish yet).
 */
function signature(s, gain, skillOf) {
  let sig = gain
  for (let i = 0; i < s.out.length; i++) {
    let b = 3
    if (!s.out[i] && TARGET - s.scores[i] <= 12) {
      const f = finishOf(s, s.scores[i], skillOf(i))
      b = f < 0.3 ? 0 : f < 0.65 ? 1 : 2
    }
    sig = sig * 4 + b
  }
  return sig
}

/**
 * Set up a search. `skillOf(team, k)` → the skill model of that team's k-th
 * upcoming thrower (k = 0 is whoever throws next for it).
 * Returns { step(n), results(), iterations, total, done }.
 */
export function createSearch({ game, field, skillOf, iterations = DEFAULT_ITERATIONS, seed, usage = null, minData = SHOW_AT }) {
  const empty = { step() {}, results: () => [], iterations: 0, total: 0, done: true, excluded: 0, hidden: 0 }
  if (!game || game.isFinished || !field?.length) return empty
  const cur = game.currentTeamIndex
  const base = makeState(game, field)
  if (base.out[cur]) return empty
  const T = base.out.length
  const seed0 = seed ?? seedOf(game, field)
  const mySkill = skillOf(cur, 0)
  const opp = nextTeam(base, cur)
  const hasOpp = opp !== cur
  const oppBefore = hasOpp ? finishChance(base, opp, skillOf(opp, 0)) : 0
  const typeOrder = candidateTypes(mySkill, usage)
  // how much data the model behind a throw has (the thrower's own, or everyone's for a guest)
  const dataOf = (a) => (a.kind === 'multi' ? mySkill.learned?.multi(a.type) : mySkill.learned?.single(a.type))?.throws ?? 0
  const offered = candidateActions(field, mySkill, usage, TARGET - base.scores[cur])
  const enough = offered.filter((a) => dataOf(a) >= minData)
  if (!enough.length) return { ...empty, excluded: offered.length }
  const actions = pruneGroups(enough, base, mySkill)
  if (!actions.length) return empty

  // ----- the root: one throw of every candidate, with the same random numbers -----
  const first = actions.map((action) => {
    const tally = { success: 0, other: 0, zero: 0, otherPins: 0, spread: 0 }
    const by = emptyBy() // the value, split by what the throw did
    let value = 0
    let finishNow = 0
    let oppFinish = 0
    let count = 0
    let gain = 0
    const k = action.pins.length
    for (let d = 0; d < FIRST_DRAWS; d++) {
      const rng = mulberry32(seedFor(seed0, d, 0x51ed))
      const s = cloneState(base)
      const thrown = new Array(T).fill(0)
      const res = throwOnce(s, cur, action, mySkill, rng)
      thrown[cur] = 1
      const f = res.fallen
      count += f.length
      gain += res.gain
      const cls = firstClass(action, f)
      if (!f.length) tally.zero += 1
      else if (action.kind === 'multi' ? f.length === k : f.length === 1 && f[0] === action.pins[0]) tally.success += 1
      else {
        tally.other += 1
        tally.otherPins += f.length
      }
      if (cls === 'spread') tally.spread += 1
      let v
      if (res.won) {
        v = 1
        finishNow += 1
      } else if (activeCount(s) <= 1) v = s.out[cur] ? 0 : 1
      else {
        const next = nextTeam(s, cur)
        v = evaluate(s, next, (team) => skillOf(team, thrown[team]))[cur]
        if (hasOpp && !s.out[opp]) oppFinish += finishChance(s, opp, skillOf(opp, thrown[opp]))
      }
      value += v
      by[cls] += v
    }
    return {
      value: value / FIRST_DRAWS,
      finishNow: finishNow / FIRST_DRAWS,
      oppAfter: hasOpp ? oppFinish / FIRST_DRAWS : 0,
      expCount: count / FIRST_DRAWS,
      avgGain: gain / FIRST_DRAWS,
      by,
      outcome: {
        success: tally.success / FIRST_DRAWS,
        other: tally.other / FIRST_DRAWS,
        zero: tally.zero / FIRST_DRAWS,
        spread: tally.spread / FIRST_DRAWS,
        otherPins: tally.other ? tally.otherPins / tally.other : 0,
      },
    }
  })
  // leave out the 1本狙い that win mostly by knocking several pins (spreadsForWins)
  let hidden = 0
  for (let a = actions.length - 1; a >= 0; a--) {
    if (actions[a].kind !== 'multi' && spreadsForWins(first[a].by, first[a].outcome)) {
      actions.splice(a, 1)
      first.splice(a, 1)
      hidden += 1
    }
  }
  if (!actions.length) return { ...empty, excluded: offered.length - enough.length, hidden }

  const root = { N: 0, W: new Float64Array(T), children: [] }
  root.prior = softmax(
    first.map((f) => f.value),
    ROOT_TEMP
  )
  const triesOf = (a) => root.children[a]?.N ?? 0

  // ----- the targets the screen shows get enough tries -----
  const focusMin = Math.round(iterations * FOCUS_SHARE)
  let focus = []
  function refocus() {
    const index = new Map(actions.map((a, i) => [a, i]))
    focus = distinctTargets(results(), FOCUS).map((r) => index.get(r.action))
  }

  // ----- one iteration -----
  function selectRoot() {
    // forced play-outs: a candidate under its share is tried first
    for (let a = 0; a < actions.length; a++) if (triesOf(a) < Math.sqrt(FORCED_K * root.prior[a] * root.N)) return a
    let low = -1
    for (const a of focus) if (triesOf(a) < focusMin && (low < 0 || triesOf(a) < triesOf(low))) low = a
    if (low >= 0) return low
    const sqrtN = Math.sqrt(root.N + 1)
    const parentQ = root.N ? root.W[cur] / root.N : 0.5
    let best = 0
    let bestScore = -Infinity
    for (let a = 0; a < actions.length; a++) {
      const n = triesOf(a)
      const q = n ? root.children[a].W[cur] / n : parentQ - FPU
      const score = q + (C_PUCT * root.prior[a] * sqrtN) / (1 + n)
      if (score > bestScore) {
        bestScore = score
        best = a
      }
    }
    return best
  }

  function select(node, list) {
    const sqrtN = Math.sqrt(node.N + 1)
    let best = list[0]
    let bestScore = -Infinity
    for (const c of list) {
      const ch = node.children.get(keyOf(c.action))
      const n = ch ? ch.N : 0
      const q = c.v + (n ? ch.diff / (n + LOOK_WEIGHT) : 0)
      const score = q + (C_DEEP * c.prior * sqrtN) / (1 + n)
      if (score > bestScore) {
        bestScore = score
        best = c
      }
    }
    return best
  }

  function playout(s, t, thrown, rng) {
    const next = (team) => skillOf(team, thrown[team])
    for (let k = 0; k < PLAYOUT_CAP; k++) {
      const sk = next(t)
      const res = throwOnce(s, t, quickThrow(s, t, sk, next, nextTeam(s, t)), sk, rng)
      thrown[t] += 1
      if (res.won) return t
      if (activeCount(s) <= 1) return lastStanding(s)
      t = nextTeam(s, t)
    }
    return -1 - t // not finished: share it out (next thrower encoded)
  }

  let done = 0
  function iterate(i) {
    const rng = mulberry32(seedFor(seed0, i, 0x7a3c))
    const s = cloneState(base)
    const thrown = new Array(T).fill(0)
    const next = (team) => skillOf(team, thrown[team])
    const path = [] // nodes and chance nodes on the way
    const looks = [] // [chance node, team, quick look] of the throws below the root
    let t = cur
    let winner = null

    // the first throw
    const a = selectRoot()
    const rootChance = (root.children[a] ??= newChance(T))
    path.push(root, rootChance)
    let chance = rootChance
    let res = throwOnce(s, t, actions[a], mySkill, rng)
    const rootClass = firstClass(actions[a], res.fallen)
    for (;;) {
      thrown[t] += 1
      if (res.won) {
        winner = t
        break
      }
      if (activeCount(s) <= 1) {
        winner = lastStanding(s)
        break
      }
      t = nextTeam(s, t)
      const sig = signature(s, res.gain, next)
      const node = chance.kids.get(sig)
      if (!node) {
        const fresh = newNode(T)
        chance.kids.set(sig, fresh)
        path.push(fresh)
        winner = playout(s, t, thrown, rng)
        break
      }
      const sk = next(t)
      const c = select(node, choices(s, t, sk, next))
      const key = keyOf(c.action)
      chance = node.children.get(key)
      if (!chance) node.children.set(key, (chance = newChance(T)))
      path.push(node, chance)
      looks.push([chance, t, c.v])
      res = throwOnce(s, t, c.action.kind === 'pack' ? packGroup(s, c.action) : c.action, sk, rng)
    }
    let reward
    if (winner >= 0) {
      reward = new Float64Array(T)
      reward[winner] = 1
    } else reward = evaluate(s, -1 - winner, next)
    for (const n of path) {
      n.N += 1
      for (let k = 0; k < T; k++) n.W[k] += reward[k]
    }
    for (const [ch, team, v] of looks) ch.diff += reward[team] - v
    ;(rootChance.by ??= emptyBy())[rootClass] += reward[cur]
  }

  // ----- stopping early: is the best throw clearly ahead? -----
  let clear = false
  function checkClear() {
    if (!focus.length || focus.some((a) => triesOf(a) < focusMin)) return false
    let best = -1
    let bq = -1
    const shown = (a) => actions[a].kind === 'multi' || !root.children[a]?.by || !spreadsForWins(root.children[a].by, first[a].outcome)
    for (let a = 0; a < actions.length; a++) {
      const ch = root.children[a]
      if (!ch || ch.N < MIN_VISITS || !shown(a)) continue
      const q = ch.W[cur] / ch.N
      if (q > bq) {
        bq = q
        best = a
      }
    }
    if (best < 0) return false
    const se = (q, n) => Math.sqrt(Math.max(q * (1 - q), 0.01) / n)
    const bse = se(bq, root.children[best].N)
    const bestKey = actions[best].pins.join(',')
    for (let a = 0; a < actions.length; a++) {
      // the same target with another type may stay close (the usual type is shown then)
      if (actions[a].pins.join(',') === bestKey) continue
      const ch = root.children[a]
      if (!ch || ch.N < MIN_VISITS || !shown(a)) continue // rarely tried: its prior already put it well behind
      const q = ch.W[cur] / ch.N
      if (bq - q < CLEAR_SE * Math.hypot(bse, se(q, ch.N))) return false
    }
    return true
  }

  // ----- the answer -----
  const myScore = base.scores[cur]
  const danger = base.misses[cur] >= 2
  let lastHidden = 0
  function results() {
    const minVisits = Math.max(MIN_VISITS, Math.round(done * 0.002))
    let out = actions.map((action, a) => {
      const ch = root.children[a]
      const visits = ch ? ch.N : 0
      const f = first[a]
      const multi = action.kind === 'multi'
      const c = multi ? multiChances(base, action.pins, action.type, mySkill) : singleChances(base, action.pins[0], action.type, mySkill)
      const dist = multi ? c.g.d : Math.hypot(base.xs[action.pins[0]], base.ys[action.pins[0]])
      const winProb = visits ? ch.W[cur] / visits : f.value
      // where the wins come from: the aimed pin alone, or two pins or more
      // (a 1本狙い that wins mostly by several pins is left out below)
      const by = visits && ch.by ? ch.by : f.by
      const nBy = visits && ch.by ? visits : FIRST_DRAWS
      const winFrom = { single: by.single / nBy, spread: by.spread / nBy }
      const spreads = !multi && spreadsForWins(by, f.outcome)
      return {
        spreads,
        dataCount: dataOf(action),
        action,
        winFrom,
        visits,
        searched: visits >= minVisits,
        winProb,
        // ± one standard error of the win rate
        se: visits ? Math.sqrt(Math.max(winProb * (1 - winProb), 0.01) / visits) : 0.5,
        distance: Math.round(dist * 10) / 10,
        pHit: c.clean,
        collateral: multi ? null : c.collateral,
        outcome: f.outcome,
        expCount: f.expCount,
        avgGain: f.avgGain,
        crowded: !multi && f.outcome.other >= 0.3,
        finishNow: f.finishNow,
        oppBefore,
        oppAfter: f.oppAfter,
        hasOpp,
        typeRank: typeOrder.indexOf(action.type),
      }
    })
    // a 1本狙い that wins mostly by knocking several pins is not suggested
    lastHidden = out.filter((r) => r.spreads).length
    out = out.filter((r) => !r.spreads)
    // throws the search tried enough come first, by win rate; the rest by their rough value
    out.sort((x, y) => y.searched - x.searched || y.winProb - x.winProb)
    for (const r of out) r.reason = reasonFor(r, myScore, danger)
    const top = out[0]
    for (const r of out) r.close = r.searched && top.winProb - r.winProb <= Math.max(0.02, 1.5 * Math.hypot(r.se, top.se))
    return out
  }

  return {
    step(n = 100) {
      const end = Math.min(iterations, done + n)
      while (done < end && !clear) {
        iterate(done++)
        if (done >= FOCUS_FROM && done % FOCUS_EVERY === 0) refocus()
        if (done >= FOCUS_FROM && done % CHECK_EVERY === 0) clear = checkClear()
      }
    },
    results,
    get iterations() {
      return done
    },
    total: iterations,
    excluded: offered.length - enough.length, // left out for too little data
    /** 1本狙い left out because they win mostly by knocking several pins */
    get hidden() {
      return hidden + lastHidden
    },
    /** stopped because the best throw was already clear */
    get clear() {
      return clear
    },
    get done() {
      return clear || done >= iterations
    },
  }
}

/** Run a whole search at once and rank the candidates (the tests and a fallback without workers). */
export function recommend({ game, field, skillOf, iterations = DEFAULT_ITERATIONS, seed, usage = null, minData = SHOW_AT }) {
  const search = createSearch({ game, field, skillOf, iterations, seed, usage, minData })
  while (!search.done) search.step(1000)
  return search.results()
}
