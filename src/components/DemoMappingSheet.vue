<script setup>
// Demo: what happens after the pins that fell are picked on the map and
// 決定 is pressed (or 失投, or 「ピンの位置を直す」).
//
// Every throw can be recorded with how it was aimed (it is never assumed):
//   1本狙い       one pin. Success = that pin and nothing else fell
//   複数ピン狙い  the k pins aimed at (k ≥ 2), tapped on a map; k = how many.
//                 Success = exactly k pins fell (k points)
//   1 pin        starts as 1本狙い at that pin (to place it straight away);
//                「狙いを変える」 opens the aim
//   2+ pins      the aim first (starts as 複数ピン狙い at the pins that fell),
//                or 記録しない → then place the pins
//   失投         the aim and 投げ方 only — positions are not asked
//   first throw of a game: ガシャ (the word is only used for this throw),
//                nothing asked but the positions
//   adjust       correct the map: every pin can be dragged
// The map slides 15 m ahead and 15 m to each side (FIELD_LIMIT), the same scale.
//
// The pins were stood up where they fell before the score is entered.
import { computed, ref } from 'vue'
import BottomSheet from './BottomSheet.vue'
import FieldMap from './FieldMap.vue'
import {
  cloneField,
  pinOf,
  slidePin,
  placePin,
  buildMoves,
  fitView,
  pickView,
  dist,
  throwDistance,
  aimTarget,
  coordSuccess,
  clampToField,
  FIELD_LIMIT,
} from '../lib/field.js'
import { GASHA, AIM_SINGLE, AIM_MULTI, AIM_BREAK } from '../lib/throwTypes.js'
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const byNum = (a, b) => a - b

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
const several = count >= 2
const isMiss = props.mode === 'miss'
const score = isMiss ? 0 : count === 1 ? props.selected[0] : count
const recordable = props.recording && props.mode !== 'adjust'

// 'single' 1本狙い | 'multi' 複数ピン狙い | 'gasha' (the opening) | 'none' (not recorded)
const kind = ref(props.opening ? 'gasha' : several ? 'multi' : 'single')
const aim = ref(props.opening ? [...ALL] : several ? [...props.selected].sort(byNum) : count === 1 ? [props.selected[0]] : [])
const type = ref(props.opening ? GASHA : props.defaultType === GASHA ? '横投げ' : props.defaultType)

const firstStep = props.mode === 'adjust' ? 'place' : isMiss ? 'aim' : several && recordable && !props.opening ? 'aim' : 'place'
const step = ref(firstStep)
const fromPlace = ref(false) // the aim was opened from the place step

const pins = ref(cloneField(props.field))
// adjust: every pin. One pin down: only that pin. Several down: every pin —
// the ones still standing may have been pushed (they keep their plain colour)
const movable = props.mode === 'adjust' || several ? ALL : [...props.selected]
const active = ref(props.mode === 'adjust' ? null : movable[0] ?? null)
const view = fitView(props.field, { left: 0.9, right: 0.9, back: 0.5, front: 2.2, minW: 2.4, aspect: 1.05 })
const aimView = pickView(props.field, 0.75)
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

const aimKind = computed(() => (kind.value === 'gasha' ? AIM_BREAK : kind.value === 'multi' ? AIM_MULTI : AIM_SINGLE))
const aimReady = computed(() => (kind.value === 'single' ? aim.value.length === 1 : kind.value === 'multi' ? aim.value.length >= 2 : true))
const willRecord = computed(() => recordable && kind.value !== 'none')
const aimDistance = computed(() => (aim.value.length ? throwDistance(aimTarget(props.field, aim.value)) : null))
const success = computed(() =>
  coordSuccess({ aimPins: aim.value, fallen: fallen.value, score, throwTypeName: type.value, aimKind: aimKind.value })
)
const aimText = computed(() => {
  if (kind.value === 'gasha') return 'ガシャ'
  if (kind.value === 'multi') return aim.value.length >= 2 ? `${aim.value.length}本狙い（${aim.value.join('・')}）` : '複数ピン狙い'
  return aim.value.length ? `${aim.value[0]}番を1本狙い` : '1本狙い'
})
const verdict = computed(() => {
  if (!aimReady.value) return kind.value === 'multi' ? '狙ったピンを2本以上選んでください' : '狙ったピンを1本選んでください'
  if (success.value) return kind.value === 'multi' ? `成功（ちょうど${aim.value.length}本）` : '成功'
  if (!fallen.value.length) return '失敗（0点）'
  if (kind.value === 'multi') return `失敗（${count}本倒れた）`
  return count === 1 ? `失敗（倒れたのは${props.selected[0]}番）` : `失敗（${count}本倒れた）`
})

function setKind(k) {
  if (k === kind.value) return
  kind.value = k
  if (k === 'single') aim.value = count === 1 ? [props.selected[0]] : aim.value.length === 1 ? aim.value : []
  else if (several && aim.value.length < 2) aim.value = [...props.selected].sort(byNum)
}
function tapAim({ n }) {
  if (kind.value === 'single') aim.value = [n]
  else aim.value = aim.value.includes(n) ? aim.value.filter((m) => m !== n) : [...aim.value, n].sort(byNum)
}
function openAim() {
  fromPlace.value = true
  step.value = 'aim'
}
function skipRecord() {
  kind.value = 'none'
  step.value = 'place'
}
function backToAim() {
  if (kind.value === 'none') kind.value = several ? 'multi' : 'single'
  step.value = 'aim'
}

const activeInfo = computed(() => {
  if (active.value == null) return null
  const now = pinOf(pins.value, active.value)
  const was = pinOf(props.field, active.value)
  return { n: active.value, x: now.x, y: now.y, moved: dist(now, was), d: throwDistance(now) }
})

function pick({ n }) {
  if (movable.includes(n)) active.value = n
}
// dragged: it follows the finger smoothly and slides around pins in its way;
// a tap on the ground puts the last touched pin there (or right next to a pin standing there)
function place({ n, x, y }) {
  const target = n ?? active.value
  if (target == null || !movable.includes(target)) return
  active.value = target
  const to = clampToField({ x, y })
  const p = n != null ? slidePin(pins.value, target, to) : placePin(pins.value, target, to)
  const cur = pins.value.find((q) => q.n === target)
  if (cur && cur.x === p.x && cur.y === p.y) return
  pins.value = pins.value.map((q) => (q.n === target ? { n: q.n, x: p.x, y: p.y } : q))
}
function resetActive() {
  if (active.value == null) return
  const was = pinOf(props.field, active.value)
  pins.value = pins.value.map((q) => (q.n === active.value ? { ...was } : q))
}

function confirm(record) {
  emit('confirm', {
    field: isMiss ? cloneField(props.field) : pins.value,
    fallen: fallen.value,
    aimPins: aim.value,
    aimKind: aimKind.value,
    type: type.value,
    record: record && willRecord.value,
  })
}

const title = computed(() => {
  if (props.mode === 'adjust') return 'ピンの位置を直す'
  if (isMiss) return '失投 — 狙い'
  if (step.value === 'aim') return count === 1 ? `狙い — ${score}番が倒れた` : `狙い — ${count}本倒れた（${score}点）`
  return several ? `${count}本（${score}点）を置く` : `${score}番を置く`
})
const sub = computed(() => {
  if (props.mode === 'adjust') return '今の地図を直します。投擲の記録は変わりません'
  if (isMiss) return `${props.playerName}さんの失投を記録します。位置は聞きません`
  if (step.value === 'aim') return 'どこを狙いましたか'
  if (props.opening) return '最初の1投（ガシャ）。立て直した位置に置いてください'
  return willRecord.value ? `${props.playerName}さんの投擲を座標つきで記録します` : '記録はせず、地図だけ更新します'
})
const fmt2 = (v) => v.toFixed(2)
</script>

<template>
  <BottomSheet :title="title" :sub="sub" close-text="入力をやめる" @close="emit('close')">
    <!-- how it was aimed: 1本狙い or 複数ピン狙い, the pins tapped on the map -->
    <template v-if="step === 'aim'">
      <div class="seg" role="radiogroup" aria-label="狙いの種類">
        <button type="button" role="radio" :aria-checked="kind === 'single'" :class="['seg-btn', { on: kind === 'single' }]" @click="setKind('single')">
          1本狙い
        </button>
        <button type="button" role="radio" :aria-checked="kind === 'multi'" :class="['seg-btn', { on: kind === 'multi' }]" @click="setKind('multi')">
          複数ピン狙い
        </button>
      </div>
      <div class="group">
        <p class="how">
          <template v-if="kind === 'single'">狙ったピンをタップします。</template>
          <template v-else>狙ったピンをすべてタップします。選んだ本数が「何本狙い」になり、ちょうどその本数が倒れたら成功です。</template>
          <template v-if="fallen.length">空色が倒れたピンです。</template>
        </p>
        <FieldMap
          :pins="field"
          :view="aimView"
          :selected="aim"
          :fallen="fallen"
          :rays="aim"
          :min-pin-px="13"
          label="狙ったピンを選ぶ地図"
          @pick="tapAim"
        />
        <p class="aim-line">
          <b>{{ aimText }}</b>
          <span v-if="aimReady && aimDistance != null" class="num">{{ aimDistance }} m</span>
          <span class="verdict">{{ verdict }}</span>
        </p>
      </div>
      <div v-if="isMiss" class="group">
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
      <template v-if="willRecord && !opening">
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
        <div class="aim-row">
          <span class="label">狙い</span>
          <b>{{ aimText }}</b>
          <span class="verdict">{{ verdict }}</span>
          <button type="button" class="link" @click="openAim">狙いを変える</button>
        </div>
      </template>
      <p v-else-if="willRecord && opening" class="summary">
        <span class="label">記録</span>
        <b>ガシャ</b>
      </p>

      <div class="group">
        <p class="how">
          <template v-if="mode === 'adjust'">直したいピンをドラッグします。タップしたピンは、地図をタップした場所へも動かせます。</template>
          <template v-else-if="movable.length > 1">色の付いたピン（倒れたピン）をそのままドラッグして、立て直した位置に置きます。倒れずに押されて動いたピンも、そのままドラッグして直せます。地図をタップすると、最後に触ったピンがそこへ動きます。</template>
          <template v-else>{{ movable[0] }}番をドラッグするか、地図をタップした場所へ置きます。</template>
          ピンは指について滑らかに動き、ほかのピンにはぶつかって沿うように動きます（重なりません）。地図は何もないところをスライドすると 15 m 先・左右 15 m まで動き、ピンを端まで運ぶと地図も一緒に動きます。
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
      <template v-if="step === 'aim' && isMiss">
        <button class="btn btn-soft narrow" @click="confirm(false)">記録しない</button>
        <button class="btn btn-primary" :disabled="!aimReady" @click="confirm(true)">
          {{ aimReady ? '記録する' : '狙ったピンを選ぶ' }}
        </button>
      </template>
      <template v-else-if="step === 'aim' && fromPlace">
        <button class="btn btn-primary" :disabled="!aimReady" @click="step = 'place'">
          {{ aimReady ? 'この狙いにする' : '狙ったピンを選ぶ' }}
        </button>
      </template>
      <template v-else-if="step === 'aim'">
        <button class="btn btn-soft narrow" @click="skipRecord">記録しない</button>
        <button class="btn btn-primary" :disabled="!aimReady" @click="step = 'place'">
          {{ aimReady ? '次へ（位置を置く）' : '狙ったピンを選ぶ' }}
        </button>
      </template>
      <template v-else-if="willRecord">
        <button v-if="firstStep === 'aim'" class="btn btn-soft narrow" @click="backToAim">戻る</button>
        <button v-else class="btn btn-soft narrow" @click="confirm(false)">記録しない</button>
        <button class="btn btn-primary" :disabled="!aimReady" @click="confirm(true)">記録する</button>
      </template>
      <template v-else>
        <button v-if="firstStep === 'aim'" class="btn btn-soft narrow" @click="backToAim">戻る</button>
        <button class="btn btn-primary" @click="confirm(false)">位置を確定</button>
      </template>
    </template>
  </BottomSheet>
</template>

<style scoped>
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
.aim-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 8px;
}
.aim-line .num {
  font-size: 0.8125rem;
  color: var(--ink-2);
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
