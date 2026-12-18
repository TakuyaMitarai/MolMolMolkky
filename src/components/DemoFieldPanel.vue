<script setup>
// Demo: the field before a throw — candidate throws ranked by win probability
// (compare and pick one), the map with the aim, and the throw type.
import { computed } from 'vue'
import FieldMap from './FieldMap.vue'
import AppIcon from './AppIcon.vue'
import { aimTarget, throwDistance, fitView } from '../lib/field.js'
import { aimLabel } from '../lib/strategy.js'

const props = defineProps({
  field: { type: Array, required: true },
  candidates: { type: Array, required: true }, // from recommend()
  aimPins: { type: Array, required: true },
  throwType: { type: String, required: true },
  throwTypes: { type: Array, required: true },
})
const emit = defineEmits(['choose', 'aim', 'type', 'adjust'])

const top = computed(() => props.candidates.slice(0, 3))
// margins grow with the spread so the outer pins are never cut off
const view = computed(() => {
  const xs = props.field.map((p) => p.x)
  const ys = props.field.map((p) => p.y)
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  const m = 0.15 + 0.09 * span
  return fitView(props.field, { left: m, right: m, back: m, front: m * 1.2, minW: 0.55, aspect: 0.62 })
})
const aim = computed(() => (props.aimPins.length ? aimTarget(props.field, props.aimPins) : null))
const aimDistance = computed(() => (aim.value ? throwDistance(aim.value) : null))

const pct = (p) => `${Math.round(p * 100)}`
const fmt2 = (v) => (Math.round(v * 100) / 100).toFixed(2)

function isChosen(c) {
  return (
    c.action.type === props.throwType &&
    c.action.pins.length === props.aimPins.length &&
    c.action.pins.every((n) => props.aimPins.includes(n))
  )
}

// the chosen aim's own numbers, also when it is not among the top three
const chosenRank = computed(() => {
  const i = props.candidates.findIndex(isChosen)
  return i < 0 ? null : { rank: i + 1, c: props.candidates[i] }
})

function pick(n) {
  emit('aim', [n])
}
</script>

<template>
  <section class="card field-card" aria-label="フィールドと候補">
    <header class="fc-head">
      <h3>候補</h3>
      <span class="fc-sub">勝率の高い順</span>
    </header>

    <ol v-if="top.length" class="cands">
      <li v-for="(c, i) in top" :key="c.action.type + c.action.pins.join('-')">
        <button :class="['cand', { on: isChosen(c) }]" :aria-pressed="isChosen(c)" @click="emit('choose', c)">
          <span class="c-rank num">{{ i + 1 }}</span>
          <span class="c-main">
            <span class="c-aim">
              <b>{{ aimLabel(c.action.pins) }}</b>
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

    <FieldMap
      :pins="field"
      :view="view"
      :aim="aimPins"
      :pin-px="11"
      label="フィールド。スキットルをタップすると狙いになります"
      @pick="pick"
    />

    <div class="aim-row">
      <p class="aim-text">
        <span class="label">狙い</span>
        <b>{{ aimPins.length ? aimLabel(aimPins) : '未選択' }}</b>
        <span v-if="aim" class="num aim-meta">
          {{ aimDistance }} m（x {{ fmt2(aim.x) }}, y {{ fmt2(aim.y) }}）
        </span>
      </p>
      <p v-if="chosenRank && chosenRank.rank > 3" class="aim-rank num">
        {{ chosenRank.rank }}位・勝率 {{ pct(chosenRank.c.winProb) }}%
      </p>
    </div>

    <div class="chips type-chips scroll-x" role="radiogroup" aria-label="投げ方">
      <button
        v-for="t in throwTypes"
        :key="t.id"
        type="button"
        role="radio"
        :aria-checked="throwType === t.name"
        :class="['chip', { selected: throwType === t.name }]"
        @click="emit('type', t.name)"
      >
        {{ t.name }}
      </button>
    </div>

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
  gap: 8px;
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
.aim-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px;
}
.aim-text {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 0.9375rem;
}
.aim-text .label {
  margin: 0;
}
.aim-meta {
  font-size: 0.75rem;
  color: var(--ink-2);
}
.aim-rank {
  flex: none;
  font-size: 0.75rem;
  color: var(--ink-2);
}
.type-chips {
  flex-wrap: nowrap;
  padding: 2px 2px 4px;
}
.type-chips .chip {
  flex: none;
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
