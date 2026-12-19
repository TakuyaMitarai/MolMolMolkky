<script setup>
// Demo: candidate throws ranked by win rate, to compare. Tapping one rings
// its target on the map in the dock (emits `target` with its pins).
// The list shows three different targets, each with its best throw type.
// The win rates come from a Monte Carlo tree search that is still running
// while `progress.done` is false — the list fills in and settles as it goes.
// The aim is not chosen here: it is asked after the pins are entered.
// The first throw of a game is always a break (ガシャ), so no candidates then.
import { computed, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { actionLabel, distinctTargets } from '../lib/strategy.js'
import { SHOW_AT } from '../lib/learning.js'

const props = defineProps({
  field: { type: Array, required: true },
  candidates: { type: Array, required: true }, // from the search (lib/mcts.js), best first
  progress: { type: Object, default: null }, // { id, iterations, total, done, clear }
  opening: { type: Boolean, default: false },
})
const emit = defineEmits(['adjust', 'target'])

// three different targets, each with its best throw type — the player's usual
// one when another type is only within noise of it
const top = computed(() => distinctTargets(props.candidates, 3))
const viewing = ref(0)
// a new search (another turn) starts from the best candidate again
watch(
  () => props.progress?.id,
  () => (viewing.value = 0)
)
// probabilities are shown only once the model behind a throw has SHOW_AT throws of data
const hidden = computed(() => top.value.length > 0 && top.value.every((c) => c.showProb === false))
const status = computed(() => {
  const p = props.progress
  if (!p) return ''
  const n = p.iterations.toLocaleString('ja-JP')
  if (!p.done) return `探索中 ${n}回`
  return p.clear ? `${n}回で決着（差がはっきりした）` : `${n}回 探索`
})
const target = computed(() => (props.opening ? [] : top.value[viewing.value]?.action.pins ?? []))
watch(target, (pins) => emit('target', pins), { immediate: true })

const pct = (p) => `${Math.round(p * 100)}`
</script>

<template>
  <section class="card field-card" aria-label="フィールドと候補">
    <template v-if="opening">
      <header class="fc-head">
        <h3>最初の1投</h3>
      </header>
      <p class="opening">最初はガシャで崩します。候補は2投目から出します。</p>
    </template>
    <template v-else>
      <header class="fc-head">
        <h3>候補</h3>
        <span class="fc-sub">勝率の高い順。タップで下の地図に印</span>
        <span v-if="hidden" class="fc-sub">確率は、その投げ方のモデルの記録が{{ SHOW_AT }}件たまってから出します（並びは仮の値で決めています）</span>
        <span v-if="status" :class="['fc-status', 'num', { running: progress && !progress.done }]" role="status">
          {{ status }}
        </span>
      </header>
      <ol v-if="top.length" class="cands">
        <li v-for="(c, i) in top" :key="c.action.kind + c.action.type + c.action.pins.join('-')">
          <button :class="['cand', { on: viewing === i }]" :aria-pressed="viewing === i" @click="viewing = i">
            <span class="c-rank num">{{ i + 1 }}</span>
            <span class="c-main">
              <span class="c-aim">
                <b>{{ actionLabel(c.action) }}</b>
                <span class="c-type">{{ c.action.type }}</span>
                <span v-if="i > 0 && c.close" class="tag outline">ほぼ同じ</span>
              </span>
              <span v-if="c.showProb !== false" class="c-why">{{ c.reason.text }}</span>
              <span v-else class="c-why">{{ c.reason.plain || c.reason.kind }}</span>
            </span>
            <span v-if="c.showProb !== false" class="c-win">
              <b class="num">{{ pct(c.winProb) }}<small>%</small></b>
              <small>{{ c.searched === false ? '目安' : '勝率' }}</small>
            </span>
            <span v-else class="c-win few">
              <b class="num">{{ c.dataCount }}<small>/{{ SHOW_AT }}</small></b>
              <small>記録</small>
            </span>
          </button>
        </li>
      </ol>
      <p v-else class="hint">候補を計算しています</p>
    </template>

    <button class="adjust" @click="emit('adjust')">
      <AppIcon name="pencil" :size="16" />ピンの位置を直す
    </button>
  </section>
</template>

<style scoped>
.field-card {
  padding: 14px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.fc-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 0 4px;
}
.fc-head h3 {
  font-size: 1rem;
  font-weight: 700;
}
.fc-sub {
  font-size: 0.75rem;
  color: var(--ink-2);
}
.fc-status {
  margin-left: auto;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--ink-2);
}
.fc-status.running {
  color: var(--navy);
}
.opening {
  padding: 0 4px;
  font-size: 0.875rem;
  color: var(--ink-2);
}
.cands {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cand {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 56px;
  padding: 8px 12px 8px 8px;
  border-radius: 14px;
  background: var(--white);
  box-shadow: inset 0 0 0 1.5px var(--line);
  text-align: left;
  transition: transform 0.08s ease, background-color 0.12s ease;
}
.cand:active {
  transform: scale(0.98);
}
.cand.on {
  background: var(--sky-100);
  box-shadow: inset 0 0 0 2px var(--navy);
}
.c-rank {
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.8125rem;
  font-weight: 700;
  background: var(--sky-100);
  color: var(--navy);
}
.cand.on .c-rank {
  background: var(--navy);
  color: var(--white);
}
.c-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.c-aim {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.c-aim b {
  font-size: 1.0625rem;
}
.c-type {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--ink-2);
}
.c-why {
  font-size: 0.75rem;
  color: var(--ink-2);
  line-height: 1.4;
}
.c-win {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.1;
}
.c-win b {
  font-size: 1.375rem;
  font-weight: 700;
}
.c-win b small {
  font-size: 0.75rem;
  margin-left: 1px;
}
.c-win > small {
  font-size: 0.6875rem;
  color: var(--ink-2);
}
.c-win.few b {
  font-size: 1rem;
  color: var(--ink-2);
}
.adjust {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  padding: 0 12px;
  border-radius: 999px;
  font-size: 0.8125rem;
  font-weight: 700;
  color: var(--navy);
  background: var(--sky-50);
  box-shadow: inset 0 0 0 1px var(--sky-200);
}
.adjust:active {
  background: var(--sky-100);
}
</style>
