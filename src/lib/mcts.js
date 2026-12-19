// Strategy search for the demo: Monte Carlo tree search (MCTS), every game
// played out until a team reaches exactly 50 or is the last one standing.
//
// The tree
//   decision node   a thrower (a team) chooses a throw
//   chance node     that throw was made; what happens is drawn from the models
//                   (lib/strategy.js throwOnce: which pins fall, where they land),
//                   and the branches are told apart by the points it scored
//                   (0 = a miss … 12). Pin positions still differ from one visit
//                   to the next (open loop): a node stands for "these throws,
//                   with these points", not one exact field.
//   values          every node keeps the wins of every team; each thrower
//                   chooses for their own team (multi-player, max^n)
//
// One iteration (all seeded: the same field, scores and iteration count give
// the same answer on every device)
//   1. selection   from the root, each thrower takes the throw with the best
//                  PUCT score: its win rate so far + C · prior · √N / (1 + n).
//                  At the root a candidate is tried at least √(2 · prior · N)
//                  times, so the runners-up get a reliable win rate too.
//   2. expansion   the first time a branch is reached, a node is added
//   3. play-out    from there everyone throws by a simple rule (lib/strategy.js
//                  rolloutAction) until someone reaches exactly 50 — over 50
//                  goes back to 25, three misses in a row and the team is out
//   4. backup      the winner's win is added to every node on the way
// It runs up to DEFAULT_ITERATIONS, and stops early (checked every 500, from
// 2000 on) once the best target is ahead of every other target by 3 standard
// errors (other types at the same target may stay close).
//
// Candidates: only throws whose model has at least SHOW_AT (50) throws of data
// — the thrower's own model, or everyone's for a guest (`minData`; the tests
// pass 0). The rest are left out; with none left there is no suggestion.
//
// Priors
//   root           every candidate (1本狙い at each pin and type, k本狙い at the
//                  best groups) is first played FIRST_DRAWS times for one throw
//                  only (the same random numbers for every candidate): how often
//                  it succeeds / scores nothing, and the state it leaves, valued
//                  by a quick share of the win. The prior is a softmax of that.
//   deeper         the thrower's usual type at every pin, and k本狙い at the
//                  tightest groups when exactly k pins would finish; the best
//                  DEEP_K by a quick value.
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
  shares,
  seedOf,
  candidateActions,
  candidateTypes,
  pruneGroups,
  pinGroups,
  singleChances,
  multiChances,
  greedyType,
  rolloutAction,
  mulberry32,
  reasonFor,
} from './strategy.js'
import { isFly } from './throwTypes.js'
import { SHOW_AT } from './learning.js'

export const DEFAULT_ITERATIONS = 10000 // at most; it stops sooner once the best throw is clear
const MIN_ITERATIONS = 2000 // before stopping early
const CHECK_EVERY = 500
const C_PUCT = 1.3
const FPU = 0.06 // an untried throw is valued a little under its parent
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

function newNode(team, teams) {
  return { team, N: 0, W: new Float64Array(teams), actions: null, prior: null, children: [] }
}

/**
 * The throws a thrower considers below the root, best first by a quick value:
 * finishing now, then points that leave a finish, no going over 50, and fewer
 * misses when two are already down.
 */
function deepActions(s, t, skill) {
  const need = TARGET - s.scores[t]
  const type = greedyType(skill)
  const list = []
  for (let n = 1; n <= 12; n++) {
    const ch = singleChances(s, n, type, skill)
    const p = ch.clean
    let v
    if (n === need) v = p
    else if (n > need) v = -0.5 * p
    else v = 0.12 * p * (n / 12) + (need - n <= 12 ? 0.08 * p : 0)
    if (s.misses[t] >= 2) v -= 0.3 * ch.zero
    list.push({ action: { kind: 'single', pins: [n], type }, v })
  }
  // k本狙い when exactly k pins would finish: the two tightest groups of k
  if (need >= 2 && need <= 6 && !isFly(type)) {
    const field = []
    for (let n = 1; n <= 12; n++) field.push({ n, x: s.xs[n], y: s.ys[n] })
    const groups = pinGroups(field, need).filter((g) => g.length === need)
    const scored = []
    for (const pins of groups) {
      const ch = multiChances(s, pins, type, skill)
      if (ch) scored.push({ pins, p: ch.clean })
    }
    scored.sort((a, b) => b.p - a.p)
    for (const { pins, p } of scored.slice(0, 2)) list.push({ action: { kind: 'multi', pins, type }, v: p })
  }
  list.sort((a, b) => b.v - a.v)
  const top = list.slice(0, DEEP_K)
  return { actions: top.map((x) => x.action), prior: softmax(top.map((x) => x.v), PRIOR_TEMP) }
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
        v = shares(s, next, (team) => skillOf(team, thrown[team]))[cur]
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

  const root = newNode(cur, T)
  root.actions = actions
  root.prior = softmax(
    first.map((f) => f.value),
    ROOT_TEMP
  )

  // ----- one iteration -----
  function select(node, t) {
    if (node === root) {
      // forced play-outs: a candidate under its share is tried first
      for (let a = 0; a < node.actions.length; a++) {
        const n = node.children[a]?.N ?? 0
        if (n < Math.sqrt(FORCED_K * node.prior[a] * node.N)) return a
      }
    }
    const sqrtN = Math.sqrt(node.N + 1)
    const parentQ = node.N ? node.W[t] / node.N : 0.5
    let best = 0
    let bestScore = -Infinity
    for (let a = 0; a < node.actions.length; a++) {
      const ch = node.children[a]
      const n = ch ? ch.N : 0
      const q = n ? ch.W[t] / n : parentQ - FPU
      const score = q + (C_PUCT * node.prior[a] * sqrtN) / (1 + n)
      if (score > bestScore) {
        bestScore = score
        best = a
      }
    }
    return best
  }

  function playout(s, t, thrown, rng) {
    for (let k = 0; k < PLAYOUT_CAP; k++) {
      const sk = skillOf(t, thrown[t])
      const res = throwOnce(s, t, rolloutAction(s, t, sk, rng), sk, rng)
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
    const path = []
    let node = root
    let t = cur
    let winner = null
    let rootChance = null // the root candidate tried, and what its throw did
    let rootClass = null
    for (;;) {
      if (!node.actions) {
        const d = deepActions(s, t, skillOf(t, thrown[t]))
        node.actions = d.actions
        node.prior = d.prior
      }
      const a = select(node, t)
      let chance = node.children[a]
      if (!chance) chance = node.children[a] = { N: 0, W: new Float64Array(T), kids: new Map() }
      const sk = skillOf(t, thrown[t])
      const res = throwOnce(s, t, node.actions[a], sk, rng)
      thrown[t] += 1
      if (node === root) {
        rootChance = chance
        rootClass = firstClass(node.actions[a], res.fallen)
      }
      path.push(node, chance)
      if (res.won) {
        winner = t
        break
      }
      if (activeCount(s) <= 1) {
        winner = lastStanding(s)
        break
      }
      t = nextTeam(s, t)
      let child = chance.kids.get(res.gain)
      if (!child) {
        child = newNode(t, T)
        chance.kids.set(res.gain, child)
        path.push(child)
        winner = playout(s, t, thrown, rng)
        break
      }
      node = child
    }
    let reward
    if (winner >= 0) {
      reward = new Float64Array(T)
      reward[winner] = 1
    } else reward = shares(s, -1 - winner, (team) => skillOf(team, thrown[team]))
    for (const n of path) {
      n.N += 1
      for (let k = 0; k < T; k++) n.W[k] += reward[k]
    }
    if (rootChance) (rootChance.by ??= emptyBy())[rootClass] += reward[cur]
  }

  // ----- stopping early: is the best throw clearly ahead? -----
  let clear = false
  function checkClear() {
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
        if (done >= MIN_ITERATIONS && done % CHECK_EVERY === 0) clear = checkClear()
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
