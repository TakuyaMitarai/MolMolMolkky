<script setup>
// Demo: the field before a throw — candidate throws ranked by win rate, to
// compare (tap one to see its target on the map), and the map itself.
// The list shows three different targets, each with its best throw type.
// The aim is not chosen here: it is asked after the pins are entered.
// The first throw of a game is always a break (ガシャ), so no candidates then.
import { computed, ref, watch } from 'vue'
import FieldMap from './FieldMap.vue'
import AppIcon from './AppIcon.vue'
import { fitView } from '../lib/field.js'
import { actionLabel, distinctTargets } from '../lib/strategy.js'

const props = defineProps({
  field: { type: Array, required: true },
  candidates: { type: Array, required: true }, // from recommend()
  opening: { type: Boolean, default: false },
})
const emit = defineEmits(['adjust'])

// three different targets, each with its best throw type — the player's usual
// one when another type is only within noise of it
const top = computed(() => distinctTargets(props.candidates, 3))
const viewing = ref(0)
watch(
  () => props.candidates,
  () => (viewing.value = 0)
)
const target = computed(() => top.value[viewing.value]?.action.pins ?? [])

// margins grow with the spread so the outer pins are never cut off
const view = computed(() => {
  const xs = props.field.map((p) => p.x)
  const ys = props.field.map((p) => p.y)
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  const m = 0.15 + 0.09 * span
  return fitView(props.field, { left: m, right: m, back: m, front: m * 1.2, minW: 0.55, aspect: 0.62 })
})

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
        <span class="fc-sub">勝率の高い順。タップで地図に表示</span>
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
              <span class="c-why">{{ c.reason.text }}</span>
            </span>
            <span class="c-win">
              <b class="num">{{ pct(c.winProb) }}<small>%</small></b>
              <small>勝率</small>
            </span>
          </button>
        </li>
      </ol>
      <p v-else class="hint">候補を計算しています</p>
    </template>

    <FieldMap :pins="field" :view="view" :highlight="opening ? [] : target" label="フィールドの地図" />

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
