<script setup>
// The learned models' scorecard (statistics screen, tab "モデル"): for each
// throw type, how the learned models predicted compared with the stand-in
// formula — log loss and calibration, each sample scored before it was
// learned. Also who uses their own model, and the models CSV.
import { computed, onMounted, ref } from 'vue'
import { useDataStore } from '../stores/dataStore'
import { evaluation, playersOf, SHOW_AT } from '../lib/learning.js'

const store = useDataStore()
onMounted(() => store.ensureModels())

const set = computed(() => {
  store.learnedVersion
  return store.learned
})
const entries = computed(() => (set.value ? evaluation(set.value) : []))
const types = computed(() => {
  const order = store.throwTypes.map((t) => t.name)
  const seen = [...new Set(entries.value.map((e) => e.type))]
  return seen.sort((a, b) => order.indexOf(a) - order.indexOf(b))
})
const type = ref(null)
const shownType = computed(() => (types.value.includes(type.value) ? type.value : types.value[0] ?? null))

// the 3-way models (success / zero / other) are judged on success and on zero, each against the rest
const KINDS = [
  { kind: 'singleA', title: '1本狙い: 成功', what: '狙った1本だけが倒れたか', pos: '成功' },
  { kind: 'singleZ', title: '1本狙い: 0点', what: '何も倒れなかったか', pos: '0点' },
  { kind: 'failTarget', title: '1本狙いの「それ以外」: 狙いも倒れたか', what: '成功でも0点でもなかったとき、狙ったピンも倒れていたか', pos: '狙いも倒れた' },
  { kind: 'failPin', title: '1本狙いの「それ以外」: 周りのピン', what: '成功でも0点でもなかったとき、狙いの近くの各ピンが倒れたか', pos: '倒れた' },
  { kind: 'multiA', title: '複数ピン狙い: 成功', what: '狙った本数ちょうどが倒れたか', pos: '成功' },
  { kind: 'multiZ', title: '複数ピン狙い: 0点', what: '何も倒れなかったか', pos: '0点' },
  { kind: 'spread', title: '倒れの伝わり方', what: '倒れたピンの近くの各ピンに、倒れが伝わったか（全員共通）', pos: '伝わった' },
]
const cards = computed(() =>
  KINDS.map((k) => ({ ...k, e: entries.value.find((e) => e.kind === k.kind && e.type === shownType.value) ?? null }))
)
const players = computed(() => (set.value && shownType.value ? playersOf(set.value, shownType.value) : []))
const aims = (p) =>
  [
    { label: '1本狙い', throws: p.single },
    { label: '複数ピン狙い', throws: p.multi },
  ]
    .filter((a) => a.throws > 0)
    .map((a) => ({ ...a, ready: a.throws >= SHOW_AT }))

const pct = (v) => Math.round(v * 100)
const better = (e) => (e.logLossStart ? Math.round((1 - e.logLossModel / e.logLossStart) * 100) : 0)

// calibration chart geometry (unit square, y up)
const S = 140
const P = 22
const px = (v) => P + v * S
const py = (v) => P + (1 - v) * S
const dot = (n, max) => 3 + 5 * Math.sqrt(n / Math.max(1, max))
const maxN = (e) => Math.max(1, ...e.model.map((b) => b.n), ...e.start.map((b) => b.n))
const line = (bins) => bins.map((b, i) => `${i ? 'L' : 'M'}${px(b.predicted).toFixed(1)},${py(b.actual).toFixed(1)}`).join(' ')

// ----- models CSV -----
const fileInput = ref(null)
const message = ref('')
function exportModels() {
  const csv = store.exportModelsCsv()
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  a.href = url
  a.download = `molkky_models_${stamp}.csv`
  a.click()
  URL.revokeObjectURL(url)
}
function onFile(e) {
  const file = e.target.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    message.value = store.importModelsCsv(String(reader.result))
      ? 'モデルを読み込みました。この端末の記録のうち、それより新しい投擲から続きを学習します。'
      : 'このファイルにはモデルが入っていません。モデルの CSV を選んでください。'
  }
  reader.readAsText(file)
  e.target.value = ''
}
const baseDate = computed(() => {
  const u = store.modelBase?.until
  if (!u) return ''
  const d = new Date(u)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
})
</script>

<template>
  <section class="group">
    <p class="intro">
      記録から学習した確率のモデルを、投げる前の予測と実際の結果で確かめています。比べる相手は、記録を使わない決め打ちの式です。
      <template v-if="set">（学習した投擲 {{ set.records }}投・作り直し {{ set.ms }} ms）</template>
    </p>
  </section>

  <div v-if="!types.length && store.modelBase" class="empty">
    <strong>読み込んだモデルを使っています</strong>
    成績は、このあとこの端末で記録した投擲から出ます。
  </div>
  <div v-else-if="!types.length" class="empty">
    <strong>まだ学習できる記録がありません</strong>
    デモ版で座標つきの投擲を記録すると、ここに投げ方ごとの成績が出ます。
  </div>

  <template v-else>
    <section class="group">
      <h2 class="label">投げ方</h2>
      <div class="chips" role="radiogroup" aria-label="投げ方">
        <button
          v-for="t in types"
          :key="t"
          type="button"
          role="radio"
          :aria-checked="shownType === t"
          :class="['chip', { selected: shownType === t }]"
          @click="type = t"
        >
          {{ t }}
        </button>
      </div>
    </section>

    <section v-if="players.length" class="group">
      <h2 class="label">人ごとのモデル</h2>
      <p class="note">登録したプレイヤーは本人の記録だけで学んだモデルを使います（全員のモデルはゲスト用）。その投げ方の記録が{{ SHOW_AT }}件たまると、候補に出ます。</p>
      <ul class="who">
        <li v-for="p in players" :key="p.name">
          <b>{{ p.name }}</b>
          <span v-for="a in aims(p)" :key="a.label" class="aim">
            <span class="num">{{ a.label }} {{ a.throws }}投</span>
            <span :class="['tag', { outline: !a.ready }]">{{ a.ready ? '候補に出る' : `候補まであと${SHOW_AT - a.throws}投` }}</span>
          </span>
        </li>
      </ul>
    </section>

    <article v-for="c in cards" :key="c.kind" class="card model-card">
      <header>
        <h3>{{ c.title }}</h3>
        <p class="what">{{ c.what }}</p>
      </header>
      <p v-if="!c.e || c.e.n < SHOW_AT" class="few">まだ記録が少なく、評価できません（{{ c.e ? c.e.n : 0 }}/{{ SHOW_AT }}件）</p>
      <template v-else>
        <dl class="nums">
          <div>
            <dt>件数</dt>
            <dd class="num">{{ c.e.n }}<small>（{{ c.pos }} {{ pct(c.e.positives / c.e.n) }}%）</small></dd>
          </div>
          <div>
            <dt>対数損失</dt>
            <dd class="num">
              {{ c.e.logLossModel.toFixed(3) }}<small> 決め打ち {{ c.e.logLossStart.toFixed(3) }}</small>
            </dd>
          </div>
          <div>
            <dt>決め打ちより</dt>
            <dd class="num">{{ Math.abs(better(c.e)) }}%<small>{{ better(c.e) >= 0 ? ' 良い' : ' 悪い' }}</small></dd>
          </div>
        </dl>
        <figure class="calib">
          <svg
            :viewBox="`0 0 ${S + P * 2} ${S + P * 2}`"
            role="img"
            :aria-label="`${c.title}の較正。予測した確率と実際の割合`"
          >
            <line :x1="px(0)" :y1="py(0)" :x2="px(1)" :y2="py(1)" class="diag" />
            <rect :x="px(0)" :y="py(1)" :width="S" :height="S" class="frame" />
            <text :x="px(0)" :y="py(0) + 14" class="tick">0</text>
            <text :x="px(1)" :y="py(0) + 14" class="tick" text-anchor="end">100%</text>
            <text :x="px(0) - 4" :y="py(1) + 4" class="tick" text-anchor="end">100</text>
            <path :d="line(c.e.start)" class="line start" />
            <path :d="line(c.e.model)" class="line model" />
            <circle
              v-for="(b, i) in c.e.start"
              :key="'s' + i"
              :cx="px(b.predicted)"
              :cy="py(b.actual)"
              :r="dot(b.n, maxN(c.e))"
              class="pt start"
            >
              <title>決め打ち: 予測 {{ pct(b.predicted) }}% → 実際 {{ pct(b.actual) }}%（{{ b.n }}件）</title>
            </circle>
            <circle
              v-for="(b, i) in c.e.model"
              :key="'m' + i"
              :cx="px(b.predicted)"
              :cy="py(b.actual)"
              :r="dot(b.n, maxN(c.e))"
              class="pt model"
            >
              <title>学習: 予測 {{ pct(b.predicted) }}% → 実際 {{ pct(b.actual) }}%（{{ b.n }}件）</title>
            </circle>
          </svg>
          <figcaption>
            <span class="key"><i class="sw model" />学習したモデル</span>
            <span class="key"><i class="sw start" />決め打ちの式</span>
            <span class="axis">横: 予測した確率　縦: 実際の割合　斜めの線に近いほど正確</span>
          </figcaption>
        </figure>
      </template>
    </article>
  </template>

  <section class="group save">
    <h2 class="label">モデルの保存</h2>
    <p class="note">
      モデルは記録から作り直せます。CSV に書き出すと、記録のない端末にモデルだけ持っていけます。読み込んだモデルからは、それより新しい記録で続きを学習します。
    </p>
    <p v-if="baseDate" class="note">
      読み込んだモデル（{{ baseDate }}まで学習済み）から続きを学習しています。
      <button type="button" class="link" @click="store.clearModelBase()">読み込んだモデルを外す</button>
    </p>
    <div class="save-row">
      <button type="button" class="btn btn-soft" @click="exportModels">書き出す</button>
      <button type="button" class="btn btn-soft" @click="fileInput?.click()">読み込む</button>
      <input ref="fileInput" type="file" accept=".csv,text/csv" hidden @change="onFile" />
    </div>
    <p v-if="message" class="note" role="status">{{ message }}</p>
  </section>
</template>

<style scoped>
.intro,
.note {
  font-size: 0.8125rem;
  color: var(--ink-2);
  line-height: 1.55;
}
.who {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.who li {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 0.875rem;
}
.who b {
  min-width: 5.5em;
}
.who .aim {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.who .num {
  color: var(--ink-2);
}
.model-card {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.model-card h3 {
  font-size: 1rem;
  font-weight: 700;
}
.what,
.few {
  font-size: 0.8125rem;
  color: var(--ink-2);
}
.nums {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin: 0;
}
.nums dt {
  font-size: 0.75rem;
  color: var(--ink-2);
}
.nums dd {
  margin: 0;
  font-size: 1.125rem;
  font-weight: 700;
}
.nums small {
  display: block;
  font-size: 0.6875rem;
  font-weight: 600;
  color: var(--ink-2);
}
.calib {
  margin: 0;
  display: flex;
  gap: 10px;
  align-items: center;
}
.calib svg {
  flex: none;
  width: 150px;
  height: 150px;
}
.frame {
  fill: none;
  stroke: var(--line);
}
.diag {
  stroke: var(--sky-300);
  stroke-dasharray: 4 4;
}
.tick {
  font-size: 10px;
  fill: var(--ink-2);
}
.line {
  fill: none;
  stroke-width: 2;
}
.line.model {
  stroke: var(--navy);
}
.line.start {
  stroke: var(--sky);
  stroke-dasharray: 5 3;
}
.pt.model {
  fill: var(--navy);
  stroke: var(--white);
  stroke-width: 2;
}
.pt.start {
  fill: var(--white);
  stroke: var(--sky);
  stroke-width: 2;
}
figcaption {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.75rem;
  color: var(--ink-2);
}
.key {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--navy);
  font-weight: 600;
}
.sw {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}
.sw.model {
  background: var(--navy);
}
.sw.start {
  background: var(--white);
  box-shadow: inset 0 0 0 2px var(--sky);
}
.axis {
  line-height: 1.5;
}
.save-row {
  display: flex;
  gap: 10px;
}
.save-row .btn {
  flex: 1;
}
.link {
  padding: 0 4px;
  font-size: 0.8125rem;
  font-weight: 700;
  color: var(--navy);
  text-decoration: underline;
  text-underline-offset: 3px;
}
</style>
