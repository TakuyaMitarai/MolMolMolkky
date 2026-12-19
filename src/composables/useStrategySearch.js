// Runs the strategy search (lib/mcts.js) in a Web Worker and exposes its
// progressive results. Falls back to the main thread (fewer iterations, in
// small slices) when a worker cannot be started.
import { ref, onBeforeUnmount, shallowRef } from 'vue'
import { createSearch, DEFAULT_ITERATIONS } from '../lib/mcts.js'

const FALLBACK_ITERATIONS = 3000
const FALLBACK_SLICE = 200

export function useStrategySearch() {
  const results = shallowRef([])
  const progress = ref(null) // { id, iterations, total, done, clear, excluded }
  let worker = null
  let sentKey = null
  let reqId = 0
  let localTimer = null

  try {
    worker = new Worker(new URL('../workers/search.worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = (e) => {
      const m = e.data
      if (m.type !== 'progress' || m.id !== reqId) return
      results.value = m.results
      progress.value = { id: m.id, iterations: m.iterations, total: m.total, done: m.done, clear: m.clear, excluded: m.excluded, hidden: m.hidden }
    }
    worker.onerror = () => {
      worker?.terminate()
      worker = null
    }
  } catch {
    worker = null
  }

  function stop() {
    reqId += 1
    if (localTimer) clearTimeout(localTimer)
    localTimer = null
    worker?.postMessage({ type: 'cancel' })
  }

  /**
   * Search a game state. `data()` → { key, users, modelsCsv } (sent to the
   * worker only when key changed); `local()` → { skillOf, usage } for the
   * fallback on the main thread.
   */
  function run(game, data, local) {
    stop()
    results.value = []
    if (!game) {
      progress.value = null
      return
    }
    const id = reqId
    progress.value = { id, iterations: 0, total: worker ? DEFAULT_ITERATIONS : FALLBACK_ITERATIONS, done: false, clear: false }
    const snapshot = JSON.parse(JSON.stringify(game))
    if (worker) {
      const d = data()
      if (d.key !== sentKey) {
        worker.postMessage({ type: 'data', key: d.key, users: JSON.parse(JSON.stringify(d.users)), modelsCsv: d.modelsCsv })
        sentKey = d.key
      }
      worker.postMessage({ type: 'search', id, game: snapshot, iterations: DEFAULT_ITERATIONS })
      return
    }
    const { skillOf, usage } = local()
    const search = createSearch({ game: snapshot, field: snapshot.field, skillOf, usage, iterations: FALLBACK_ITERATIONS })
    const slice = () => {
      if (id !== reqId) return
      search.step(FALLBACK_SLICE)
      results.value = search.results()
      progress.value = { id, iterations: search.iterations, total: search.total, done: search.done, clear: search.clear, excluded: search.excluded, hidden: search.hidden }
      if (!search.done) localTimer = setTimeout(slice, 0)
    }
    localTimer = setTimeout(slice, 0)
  }

  onBeforeUnmount(() => {
    stop()
    worker?.terminate()
  })

  return { results, progress, run, stop }
}
