<script setup>
// Demo: manual mapping after the score is in. The fallen pins have already
// been stood up again, so the user drags the pins that moved to where they
// stand now. One fallen pin = the score's number; when several fell, the user
// picks them and the aim. Emits the new field and what fell.
import { computed, ref } from 'vue'
import BottomSheet from './BottomSheet.vue'
import FieldMap from './FieldMap.vue'
import { cloneField, pinOf, snapPoint, buildMoves, fitView, dist, throwDistance } from '../lib/field.js'
import { aimLabel } from '../lib/strategy.js'

const props = defineProps({
  score: { type: Number, default: null }, // null when only correcting positions
  field: { type: Array, required: true }, // positions before the throw
  aimPins: { type: Array, default: () => [] },
  throwType: { type: String, default: '' },
  recording: { type: Boolean, default: false },
  playerName: { type: String, default: '' },
})
const emit = defineEmits(['confirm', 'close'])

const adjustOnly = props.score == null
const pins = ref(cloneField(props.field))
const canMulti = !adjustOnly && props.recording && props.score >= 2
const multi = ref(canMulti && props.throwType === 'ガシャ')
const fallenSel = ref([])
const aimSel = ref([...props.aimPins])
const editAim = ref(false)
const active = ref(!adjustOnly && props.score > 0 ? props.score : null)

// fixed while the sheet is open so the map does not jump during a drag
const view = fitView(props.field, { left: 0.9, right: 0.9, back: 0.5, front: 2.2, minW: 2.4, aspect: 1.05 })

const fallen = computed(() => {
  if (adjustOnly || !props.score) return []
  return multi.value ? fallenSel.value : [props.score]
})
const moves = computed(() => buildMoves(props.field, pins.value, fallen.value))
const movedSet = computed(() => new Set(moves.value.filter((m) => m.distance > 0).map((m) => m.n)))

const activeInfo = computed(() => {
  if (active.value == null) return null
  const now = pinOf(pins.value, active.value)
  const was = pinOf(props.field, active.value)
  return { n: active.value, x: now.x, y: now.y, moved: Math.round(dist(now, was) * 100) / 100, d: throwDistance(now) }
})

// one pin recorded, but another pin moved farther: maybe several fell
const maybeSeveral = computed(() => {
  if (!props.recording || multi.value || !canMulti) return false
  const own = moves.value.find((m) => m.n === props.score)?.distance ?? 0
  return moves.value.some((m) => m.n !== props.score && m.distance > own + 0.05)
})

const needCount = computed(() => (multi.value ? props.score : 0))
const canRecord = computed(() => {
  if (!multi.value) return true
  return fallenSel.value.length === props.score && aimSel.value.length > 0
})

function place(pt) {
  if (active.value == null) return
  const p = snapPoint(pt, pins.value, active.value)
  pins.value = pins.value.map((q) => (q.n === active.value ? { n: q.n, x: p.x, y: p.y } : q))
}
function pick(n) {
  active.value = n
}
function resetActive() {
  if (active.value == null) return
  const was = pinOf(props.field, active.value)
  pins.value = pins.value.map((q) => (q.n === active.value ? { ...was } : q))
}
function toggleFallen(n) {
  const set = new Set(fallenSel.value)
  if (set.has(n)) set.delete(n)
  else {
    set.add(n)
    active.value = n
  }
  fallenSel.value = [...set].sort((a, b) => a - b)
}
function toggleAim(n) {
  const set = new Set(aimSel.value)
  if (set.has(n)) set.delete(n)
  else set.add(n)
  aimSel.value = [...set].sort((a, b) => a - b)
}
function setMulti(on) {
  multi.value = on
  if (on && !fallenSel.value.length) {
    // start from the pins that were moved
    fallenSel.value = [...movedSet.value].slice(0, props.score)
  }
}

function confirm(record) {
  emit('confirm', {
    field: pins.value,
    fallen: fallen.value,
    aimPins: aimSel.value,
    record,
  })
}

const title = adjustOnly ? 'ピンの位置を直す' : props.score === 0 ? '失投 — 動いたピンを置く' : `${props.score}点 — 動いたピンを置く`
const sub = adjustOnly
  ? '今の地図を直します。投擲の記録は変わりません'
  : props.recording
    ? `${props.playerName}さんの投擲を座標つきで記録します`
    : '記録はせず、地図だけ更新します'
const fmt2 = (v) => v.toFixed(2)
</script>

<template>
  <BottomSheet :title="title" :sub="sub" close-text="入力をやめる" @close="emit('close')">
    <div v-if="canMulti" class="seg" role="radiogroup" aria-label="倒れた本数">
      <button type="button" role="radio" :aria-checked="!multi" :class="['seg-btn', { on: !multi }]" @click="setMulti(false)">
        1本（{{ score }}番）
      </button>
      <button type="button" role="radio" :aria-checked="multi" :class="['seg-btn', { on: multi }]" @click="setMulti(true)">
        複数本（{{ score }}本）
      </button>
    </div>

    <div class="group">
      <p class="how">
        ピンを選び、地図をタップかドラッグして今の位置に置きます。10 cm 単位で吸着します。
      </p>
      <FieldMap
        :pins="pins"
        :view="view"
        :aim="aimSel"
        :fallen="fallen"
        :active="active"
        :moves="moves"
        :pin-px="12"
        editable
        label="ピンを置く地図"
        @pick="pick"
        @place="place"
      />
      <p v-if="activeInfo" class="readout num">
        <b>{{ activeInfo.n }}番</b>
        <span>x {{ fmt2(activeInfo.x) }}・y {{ fmt2(activeInfo.y) }}</span>
        <span>移動 {{ activeInfo.moved.toFixed(2) }} m</span>
        <button v-if="activeInfo.moved > 0" class="link" @click="resetActive">元の位置</button>
      </p>
      <p v-else class="readout muted">動かすピンを選んでください</p>
    </div>

    <p v-if="maybeSeveral" class="notice warn" role="status">
      <span>{{ score }}番よりほかのピンが大きく動いています。複数本倒れていませんか。</span>
      <button class="btn btn-soft small" @click="setMulti(true)">複数本にする</button>
    </p>

    <div v-if="multi" class="group">
      <span class="label">倒れたピン（{{ fallenSel.length }} / {{ needCount }}本）</span>
      <div class="pin-grid">
        <button
          v-for="n in 12"
          :key="'f' + n"
          type="button"
          :class="['pin-key', 'pick', { selected: fallenSel.includes(n) }]"
          :aria-pressed="fallenSel.includes(n)"
          @click="toggleFallen(n)"
        >
          {{ n }}
        </button>
      </div>
    </div>

    <div class="group">
      <span class="label">動かすピン</span>
      <div class="pin-grid">
        <button
          v-for="n in 12"
          :key="'a' + n"
          type="button"
          :class="['pin-key', 'pick', { selected: active === n, moved: movedSet.has(n) && active !== n }]"
          :aria-pressed="active === n"
          :aria-label="`${n}番を動かす${movedSet.has(n) ? '（移動済み）' : ''}`"
          @click="active = n"
        >
          {{ n }}
        </button>
      </div>
    </div>

    <div v-if="recording && !adjustOnly" class="group">
      <div class="aim-line">
        <span class="label">狙い</span>
        <b>{{ aimSel.length ? aimLabel(aimSel) : '未選択' }}</b>
        <span class="type">{{ throwType }}</span>
        <button v-if="!multi" class="link" @click="editAim = !editAim">{{ editAim ? '閉じる' : '直す' }}</button>
      </div>
      <p v-if="multi" class="how">複数本のときは、狙ったピンを選び直してください（まとまりを狙ったなら複数選べます）。</p>
      <div v-if="editAim || multi" class="pin-grid">
        <button
          v-for="n in 12"
          :key="'t' + n"
          type="button"
          :class="['pin-key', 'pick', { selected: aimSel.includes(n) }]"
          :aria-pressed="aimSel.includes(n)"
          @click="toggleAim(n)"
        >
          {{ n }}
        </button>
      </div>
    </div>

    <template #footer>
      <template v-if="recording && !adjustOnly">
        <button class="btn btn-soft narrow" @click="confirm(false)">記録しない</button>
        <button class="btn btn-primary" :disabled="!canRecord" @click="confirm(true)">
          {{ canRecord ? '記録する' : `倒れたピンを${needCount}本選ぶ` }}
        </button>
      </template>
      <button v-else class="btn btn-primary" @click="confirm(false)">位置を確定</button>
    </template>
  </BottomSheet>
</template>

<style scoped>
.how {
  font-size: 0.8125rem;
  color: var(--ink-2);
}
.readout {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-height: 28px;
  font-size: 0.875rem;
}
.readout b {
  font-size: 1rem;
}
.readout.muted {
  color: var(--ink-2);
}
.link {
  min-height: 32px;
  padding: 0 4px;
  font-size: 0.8125rem;
  font-weight: 700;
  color: var(--navy);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.notice.warn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.btn.small {
  min-height: 40px;
  padding: 0 14px;
  font-size: 0.875rem;
}
.pin-key.moved {
  background: var(--sky-100);
  box-shadow: inset 0 0 0 1.5px var(--navy);
}
.aim-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.aim-line .label {
  margin: 0;
}
.aim-line .type {
  font-size: 0.8125rem;
  color: var(--ink-2);
  flex: 1;
}
</style>
