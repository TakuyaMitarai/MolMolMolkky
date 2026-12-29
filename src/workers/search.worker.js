// The strategy search (lib/mcts.js) off the main thread, so the screen never
// stalls. Messages:
//   { type: 'data', key, users, modelsCsv }   the records and learned models
//                                              (sent only when they changed)
//   { type: 'search', id, game, iterations }  search this state; replies
//       { type: 'progress', id, results, iterations, total, done, clear, excluded }
//       every PROGRESS_EVERY iterations and at the end
//   { type: 'cancel' }                         stop the running search
// A new search stops the one before it.
import { createSearch } from '../lib/mcts.js'
import { skillsForGame } from '../lib/skill.js'
import { parseModelsCsv } from '../lib/learning.js'

const CHUNK = 250 // iterations between looks at the message queue
const PROGRESS_EVERY = 1000
const TIME_LIMIT = 5000 // ms: a slow phone stops here with what it has (others finish every iteration, always with the same answer)

let data = { key: null, users: [], set: null }
let job = 0

function skillOfFor(game, sk) {
  return (teamIndex, k) => {
    const team = game.teams[teamIndex]
    const player = team.players[(team.currentPlayerIndex + k) % team.players.length]
    return sk.byPlayer.get(player?.id) ?? sk.average
  }
}

self.onmessage = async (e) => {
  const m = e.data
  if (m.type === 'data') {
    data = { key: m.key, users: m.users ?? [], set: m.modelsCsv ? parseModelsCsv(m.modelsCsv) : null }
    return
  }
  if (m.type === 'cancel') {
    job += 1
    return
  }
  if (m.type !== 'search') return
  const mine = ++job
  const game = m.game
  const sk = skillsForGame(game, data.users, data.set)
  const search = createSearch({
    game,
    field: game.field,
    skillOf: skillOfFor(game, sk),
    usage: sk.average.usage,
    iterations: m.iterations,
  })
  const started = performance.now()
  let posted = -1
  for (;;) {
    if (!search.done) search.step(CHUNK)
    const over = search.done || performance.now() - started >= TIME_LIMIT
    if (over || search.iterations - posted >= PROGRESS_EVERY) {
      posted = search.iterations
      self.postMessage({
        type: 'progress',
        id: m.id,
        results: search.results(),
        iterations: search.iterations,
        total: search.total,
        done: over,
        clear: search.clear ?? false,
        excluded: search.excluded ?? 0, // throws left out for too little data
        hidden: search.hidden ?? 0, // 1本狙い left out: they win mostly by knocking several pins
      })
    }
    if (over) return
    await new Promise((r) => setTimeout(r, 0)) // let a newer request in
    if (mine !== job) return
  }
}
