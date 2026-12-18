<script setup>
// Demo: what happens after the pins that fell are picked on the rack and
// 決定 is pressed (or 失投, or 「ピンの位置を直す」).
//
//   1 pin      投げ方 → place that pin (aim = that pin, success). 「狙いは別のピン」
//              picks the pin that was really aimed at → a failure
//   2+ pins    複数ピン / 一品狙い / 記録しない
//              複数ピン: no aim (and no success), only 投げ方
//              一品狙い: the aimed pin and 投げ方 — a failure: more than one pin fell
//              → place the picked pins (each can be dragged straight away)
//   失投       the aimed pin and 投げ方 only — positions are not asked
//   first throw of a game: ガシャ (the word is only used for this throw),
//              nothing asked but the positions
//   adjust     correct the map: every pin can be dragged
// The map slides 15 m ahead and 15 m to each side (FIELD_LIMIT), the same scale.
//
// The pins were stood up where they fell before the score is entered.
import { computed, ref } from 'vue'
import BottomSheet from './BottomSheet.vue'
import FieldMap from './FieldMap.vue'
import {
  cloneField,
  pinOf,
  snapPoint,
  buildMoves,
  fitView,
  dist,
  throwDistance,
  aimTarget,
  coordSuccess,
  clampToField,
  FIELD_LIMIT,
} from '../lib/field.js'
import { aimLabel } from '../lib/strategy.js'
import { GASHA, AIM_SINGLE, AIM_MULTI, AIM_BREAK } from '../lib/throwTypes.js'
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

const props = defineProps({
  mode: { type: String, default: 'throw' }, // 'throw' | 'miss' | 'adjust'
  selected: { type: Array, default: () => [] }, // the pins that fell
  field: { type: Array, required: true }, // positions before the throw
  recording: { type: Boolean, default: false },
  opening: { type: Boolean, default: false }, // first throw of the game
  throwTypes: { type: Array, default: () => [] },
  defaultType: { type: String, default: '横投げ' },
  playerName: { type: String, default: '' },
})
const emit = defineEmits(['confirm', 'close'])

const count = props.selected.length
const multi = count >= 2
const score = props.mode === 'miss' ? 0 : count === 1 ? props.selected[0] : count
const recordable = props.recording && props.mode !== 'adjust'

const kind = ref(props.opening ? 'gasha' : multi ? null : 'single') // 'single' | 'gasha' (opening) | 'multi' | 'aim' | 'none'
const type = ref(props.opening ? GASHA : props.defaultType === GASHA ? '横投げ' : props.defaultType)
const aimPin = ref(null) // for 一品狙い and 失投
const otherAim = ref(null) // 1 pin: the pin really aimed at, when it was not the one that fell
const choosingOther = ref(false)

const firstStep = props.mode === 'adjust' ? 'place' : props.mode === 'miss' ? 'miss' : multi && recordable && !props.opening ? 'kind' : 'place'
const step = ref(firstStep)

const pins = ref(cloneField(props.field))
// adjust: every pin. One pin down: only that pin. Several down: every pin —
// the ones still standing may have been pushed (they keep their plain colour)
const movable = props.mode === 'adjust' || multi ? ALL : [...props.selected]
const active = ref(props.mode === 'adjust' ? null : movable[0] ?? null)
const view = fitView(props.field, { left: 0.9, right: 0.9, back: 0.5, front: 2.2, minW: 2.4, aspect: 1.05 })
// the map can slide over the whole area where pins may be put (a little margin to see the edge)
const bounds = {
  minX: FIELD_LIMIT.minX - 0.3,
  maxX: FIELD_LIMIT.maxX + 0.3,
  minY: FIELD_LIMIT.minY - 0.5,
  maxY: FIELD_LIMIT.maxY + 0.3,
}

const fallen = computed(() => (props.mode === 'throw' ? props.selected : []))
const moves = computed(() => buildMoves(props.field, pins.value, fallen.value))
const nonGashaTypes = computed(() => props.throwTypes.filter((t) => t.name !== GASHA))

const aimPins = computed(() => {
  if (props.mode === 'miss') return aimPin.value ? [aimPin.value] : []
  if (kind.value === 'single') return otherAim.value && type.value !== GASHA ? [otherAim.value] : [props.selected[0]]
  if (kind.value === 'aim') return aimPin.value ? [aimPin.value] : []
  if (kind.value === 'gasha') return ALL // the opening: the whole rack
  return [] // 複数ピン: no aim
})
const willRecord = computed(() => recordable && kind.value !== 'none')
const aimDistance = computed(() => (aimPins.value.length ? throwDistance(aimTarget(props.field, aimPins.value)) : null))
const success = computed(() =>
  coordSuccess({ aimPins: aimPins.value, fallen: fallen.value, score, throwTypeName: type.value })
)
const showOtherAim = computed(() => kind.value === 'single' && willRecord.value && !props.opening && type.value !== GASHA)
function chooseOther(n) {
  otherAim.value = n === props.selected[0] ? null : n
  choosingOther.value = false
}

const activeInfo = computed(() => {
  if (active.value == null) return null
  const now = pinOf(pins.value, active.value)
  const was = pinOf(props.field, active.value)
  return { n: active.value, x: now.x, y: now.y, moved: dist(now, was), d: throwDistance(now) }
})

function chooseKind(k) {
  kind.value = k
  if (k === 'gasha') type.value = GASHA
  else if (type.value === GASHA) type.value = props.defaultType === GASHA ? '横投げ' : props.defaultType
  step.value = k === 'aim' ? 'aim' : 'place'
}
const aimKind = computed(() => (kind.value === 'gasha' ? AIM_BREAK : kind.value === 'multi' ? AIM_MULTI : AIM_SINGLE))
function back() {
  if (step.value === 'place' && kind.value === 'aim') step.value = 'aim'
  else step.value = 'kind'
}

function pick({ n }) {
  if (movable.includes(n)) active.value = n
}
function place({ n, x, y }) {
  const target = n ?? active.value
  if (target == null || !movable.includes(target)) return
  active.value = target
  const p = snapPoint(clampToField({ x, y }), pins.value, target)
  pins.value = pins.value.map((q) => (q.n === target ? { n: q.n, x: p.x, y: p.y } : q))
}
function resetActive() {
  if (active.value == null) return
  const was = pinOf(props.field, active.value)
  pins.value = pins.value.map((q) => (q.n === active.value ? { ...was } : q))
}

function confirm(record) {
  emit('confirm', {
    field: props.mode === 'miss' ? cloneField(props.field) : pins.value,
    fallen: fallen.value,
    aimPins: aimPins.value,
    aimKind: aimKind.value,
    type: type.value,
    record: record && willRecord.value,
  })
}

const title = computed(() => {
  if (props.mode === 'adjust') return 'ピンの位置を直す'
  if (props.mode === 'miss') return '失投 — 狙ったピン'
  if (step.value === 'kind') return `${count}本倒れた（${score}点）`
  if (step.value === 'aim') return '狙ったピン'
  return multi ? `${count}本（${score}点）を置く` : `${score}番を置く`
})
const sub = computed(() => {
  if (props.mode === 'adjust') return '今の地図を直します。投擲の記録は変わりません'
  if (props.mode === 'miss') return `${props.playerName}さんの失投を記録します。位置は聞きません`
  if (step.value === 'kind') return 'どの投げ方でしたか'
  if (props.opening) return '最初の1投（ガシャ）。立て直した位置に置いてください'
  return willRecord.value ? `${props.playerName}さんの投擲を座標つきで記録します` : '記録はせず、地図だけ更新します'
})
const fmt2 = (v) => v.toFixed(2)
</script>

<template>
  <BottomSheet :title="title" :sub="sub" close-text="入力をやめる" @close="emit('close')">
    <!-- 2+ pins: how was it thrown -->
    <div v-if="step === 'kind'" class="kinds">
      <button class="kind" @click="chooseKind('multi')">
        <strong>複数ピン</strong>
        <span>まとめて倒しにいった。狙いは聞かず、投げ方だけ選びます</span>
      </button>
      <button class="kind" @click="chooseKind('aim')">
        <strong>一品狙い</strong>
        <span>1本を狙って、ほかも倒れた。失敗として記録します。次に狙いを選びます</span>
      </button>
      <button class="kind quiet" @click="chooseKind('none')">
        <strong>記録しない</strong>
        <span>位置だけ置いて、投擲の記録は残さない</span>
      </button>
    </div>

    <!-- 一品狙い / 失投: which pin was aimed, and how -->
    <template v-if="step === 'aim' || step === 'miss'">
      <div class="group">
        <span class="label">狙ったピン</span>
        <div class="pin-grid">
          <button
            v-for="n in 12"
            :key="'aim' + n"
            type="button"
            :class="['pin-key', 'pick', { selected: aimPin === n }]"
            :aria-pressed="aimPin === n"
            @click="aimPin = n"
          >
            {{ n }}
          </button>
        </div>
      </div>
      <div class="group">
        <span class="label">投げ方</span>
        <div class="chips" role="radiogroup" aria-label="投げ方">
          <button
            v-for="t in nonGashaTypes"
            :key="t.id"
            type="button"
            role="radio"
            :aria-checked="type === t.name"
            :class="['chip', { selected: type === t.name }]"
            @click="type = t.name"
          >
            {{ t.name }}
          </button>
        </div>
      </div>
    </template>

    <!-- placing the pins -->
    <template v-if="step === 'place'">
      <div v-if="(kind === 'single' || kind === 'multi') && willRecord && !opening" class="group">
        <span class="label">投げ方</span>
        <div class="chips" role="radiogroup" aria-label="投げ方">
          <button
            v-for="t in kind === 'multi' ? nonGashaTypes : throwTypes"
            :key="t.id"
            type="button"
            role="radio"
            :aria-checked="type === t.name"
            :class="['chip', { selected: type === t.name }]"
            @click="type = t.name"
          >
            {{ t.name }}
          </button>
        </div>
        <p v-if="kind === 'multi'" class="verdict">複数ピン（{{ count }}本）。成功・失敗はつけません</p>
      </div>
      <p v-else-if="willRecord && kind !== 'single' && kind !== 'multi'" class="summary">
        <span class="label">記録</span>
        <b>{{ kind === 'gasha' ? 'ガシャ' : `${aimLabel(aimPins)}狙い・${type}` }}</b>
        <span v-if="aimDistance != null" class="num">{{ aimDistance }} m</span>
        <span v-if="kind === 'aim'" class="verdict">失敗（{{ count }}本倒れた）</span>
      </p>

      <!-- 1 pin: the aim is that pin, unless it was not the one aimed at -->
      <div v-if="showOtherAim" class="group">
        <div class="aim-row">
          <span class="label">狙い</span>
          <b>{{ aimPins[0] }}番</b>
          <span class="verdict">{{ success ? '成功' : `失敗（倒れたのは${selected[0]}番）` }}</span>
          <button type="button" class="link" :aria-expanded="choosingOther" @click="choosingOther = !choosingOther">
            {{ otherAim ? '選び直す' : '狙いは別のピン' }}
          </button>
          <button v-if="otherAim" type="button" class="link" @click="chooseOther(selected[0])">倒れたピンに戻す</button>
        </div>
        <div v-if="choosingOther" class="pin-grid" aria-label="狙ったピン">
          <button
            v-for="n in 12"
            :key="'oa' + n"
            type="button"
            :class="['pin-key', 'pick', { selected: aimPins[0] === n }]"
            :aria-pressed="aimPins[0] === n"
            @click="chooseOther(n)"
          >
            {{ n }}
          </button>
        </div>
      </div>

      <div class="group">
        <p class="how">
          <template v-if="mode === 'adjust'">直したいピンをドラッグします。タップしたピンは、地図をタップした場所へも動かせます。</template>
          <template v-else-if="movable.length > 1">色の付いたピン（倒れたピン）をそのままドラッグして、立て直した位置に置きます。倒れずに押されて動いたピンも、そのままドラッグして直せます。地図をタップすると、最後に触ったピンがそこへ動きます。</template>
          <template v-else>{{ movable[0] }}番をドラッグするか、地図をタップした場所へ置きます。</template>
          10 cm 単位で吸着します。地図は何もないところをスライドすると 15 m 先・左右 15 m まで動き、ピンを端まで運ぶと地図も一緒に動きます。
        </p>
        <FieldMap
          :pins="pins"
          :view="view"
          :fallen="fallen"
          :movable="movable"
          :active="active"
          :moves="moves"
          :bounds="bounds"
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
        <p v-else class="readout muted">直したいピンをタップしてください</p>
      </div>
    </template>

    <template #footer>
      <template v-if="step === 'kind'">
        <span class="foot-note">選ぶと次に進みます</span>
      </template>
      <template v-else-if="step === 'aim'">
        <button class="btn btn-soft narrow" @click="step = 'kind'">戻る</button>
        <button class="btn btn-primary" :disabled="!aimPin" @click="step = 'place'">
          {{ aimPin ? '次へ（位置を置く）' : '狙ったピンを選ぶ' }}
        </button>
      </template>
      <template v-else-if="step === 'miss'">
        <button class="btn btn-soft narrow" @click="confirm(false)">記録しない</button>
        <button class="btn btn-primary" :disabled="!aimPin" @click="confirm(true)">
          {{ aimPin ? '記録する' : '狙ったピンを選ぶ' }}
        </button>
      </template>
      <template v-else-if="willRecord">
        <button v-if="firstStep === 'kind'" class="btn btn-soft narrow" @click="back">戻る</button>
        <button v-else class="btn btn-soft narrow" @click="confirm(false)">記録しない</button>
        <button class="btn btn-primary" @click="confirm(true)">記録する</button>
      </template>
      <template v-else>
        <button v-if="firstStep === 'kind'" class="btn btn-soft narrow" @click="back">戻る</button>
        <button class="btn btn-primary" @click="confirm(false)">位置を確定</button>
      </template>
    </template>
  </BottomSheet>
</template>

<style scoped>
.kinds {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.kind {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-height: 64px;
  padding: 12px 16px;
  border-radius: 16px;
  text-align: left;
  background: var(--sky-50);
  box-shadow: inset 0 0 0 1.5px var(--sky-200);
  transition: transform 0.08s ease, background-color 0.12s ease;
}
.kind:active {
  transform: scale(0.98);
  background: var(--sky-100);
}
.kind strong {
  font-size: 1.0625rem;
}
.kind span {
  font-size: 0.8125rem;
  color: var(--ink-2);
}
.kind.quiet {
  background: var(--white);
  box-shadow: inset 0 0 0 1.5px var(--line);
}
.summary {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.summary .label {
  margin: 0;
}
.summary .num {
  font-size: 0.8125rem;
  color: var(--ink-2);
}
.verdict {
  font-size: 0.8125rem;
  font-weight: 700;
  color: var(--navy);
}
.aim-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
}
.aim-row .label {
  margin: 0;
}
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
.foot-note {
  flex: 1;
  text-align: center;
  font-size: 0.8125rem;
  color: var(--ink-2);
  align-self: center;
}
</style>
