<script setup>
// Top-down map of the 12 skittles in ground coordinates (metres, throwing
// position at (0, 0), +y away from the thrower). Used to show the field and,
// with `editable`, to place pins by hand (demo / manual mapping).
//
// Taps: on a pin → `pick` (its number); elsewhere, when editable → `place`
// (the point). Dragging the active pin emits `place` as it moves.
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'

const props = defineProps({
  pins: { type: Array, required: true }, // [{ n, x, y }]
  view: { type: Object, required: true }, // { minX, maxX, minY, maxY } in metres
  aim: { type: Array, default: () => [] },
  fallen: { type: Array, default: () => [] },
  active: { type: Number, default: null },
  moves: { type: Array, default: () => [] }, // [{ n, kind, from, to }]
  editable: { type: Boolean, default: false },
  pinPx: { type: Number, default: 11 },
  label: { type: String, default: 'スキットルの位置' },
})
const emit = defineEmits(['pick', 'place'])

const svgEl = ref(null)
const widthPx = ref(340)
let ro = null
onMounted(() => {
  if (!svgEl.value) return
  widthPx.value = svgEl.value.clientWidth || 340
  ro = new ResizeObserver(() => {
    if (svgEl.value?.clientWidth) widthPx.value = svgEl.value.clientWidth
  })
  ro.observe(svgEl.value)
})
onBeforeUnmount(() => ro?.disconnect())

const w = computed(() => props.view.maxX - props.view.minX)
const h = computed(() => props.view.maxY - props.view.minY)
const viewBox = computed(() => `${props.view.minX} ${-props.view.maxY} ${w.value} ${h.value}`)
const k = computed(() => w.value / widthPx.value) // metres per CSS pixel
const r = computed(() => props.pinPx * k.value)
const font = computed(() => 11 * k.value)

// grid every metre (every 50 cm when zoomed in)
const grid = computed(() => {
  const step = w.value > 2.2 ? 1 : 0.5
  const xs = []
  const ys = []
  for (let x = Math.ceil(props.view.minX / step) * step; x <= props.view.maxX; x += step) xs.push(+x.toFixed(2))
  for (let y = Math.ceil(props.view.minY / step) * step; y <= props.view.maxY; y += step) ys.push(+y.toFixed(2))
  return { xs, ys, step }
})

const aimSet = computed(() => new Set(props.aim))
const fallenSet = computed(() => new Set(props.fallen))
// draw the highlighted pins last so they sit on top
const ordered = computed(() => {
  const rank = (p) => (p.n === props.active ? 3 : aimSet.value.has(p.n) ? 2 : fallenSet.value.has(p.n) ? 1 : 0)
  return [...props.pins].sort((a, b) => rank(a) - rank(b) || a.n - b.n)
})
const shownMoves = computed(() => props.moves.filter((m) => Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) > 0.02))

// ----- pointer -----
let start = null
let dragging = false
let onActive = false

function toWorld(e) {
  const svg = svgEl.value
  const ctm = svg.getScreenCTM()
  if (!ctm) return { x: 0, y: 0 }
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse())
  return { x: p.x, y: -p.y }
}
function nearestPin(pt, within) {
  let best = null
  let bd = Infinity
  for (const p of props.pins) {
    const d = Math.hypot(p.x - pt.x, p.y - pt.y)
    if (d < bd) {
      bd = d
      best = p
    }
  }
  return best && bd <= within ? best : null
}
function onDown(e) {
  start = { x: e.clientX, y: e.clientY }
  dragging = false
  const pt = toWorld(e)
  const act = props.active != null ? props.pins.find((p) => p.n === props.active) : null
  onActive = !!(props.editable && act && Math.hypot(act.x - pt.x, act.y - pt.y) <= r.value * 1.8)
  if (onActive) svgEl.value.setPointerCapture?.(e.pointerId)
}
function onMove(e) {
  if (!start) return
  if (!dragging && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6) dragging = true
  if (dragging && onActive) emit('place', toWorld(e))
}
function onUp(e) {
  if (!start) return
  const wasDrag = dragging
  start = null
  dragging = false
  if (wasDrag) return
  const pt = toWorld(e)
  const hit = nearestPin(pt, r.value * 1.4)
  if (hit && !(onActive && hit.n === props.active)) emit('pick', hit.n)
  else if (props.editable) emit('place', pt)
}
function onCancel() {
  start = null
  dragging = false
}

const fmt = (v) => (Math.round(v * 10) / 10).toString()
</script>

<template>
  <svg
    ref="svgEl"
    :class="['field-map', { editable }]"
    :viewBox="viewBox"
    preserveAspectRatio="xMidYMid meet"
    role="img"
    :aria-label="label"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onCancel"
  >
    <!-- ground grid: metres from the throwing position -->
    <g class="grid">
      <line
        v-for="x in grid.xs"
        :key="'x' + x"
        :x1="x"
        :x2="x"
        :y1="-view.maxY"
        :y2="-view.minY"
        :stroke-width="(x === 0 ? 1.2 : 0.8) * k"
        :class="{ axis: x === 0 }"
      />
      <line
        v-for="y in grid.ys"
        :key="'y' + y"
        :x1="view.minX"
        :x2="view.maxX"
        :y1="-y"
        :y2="-y"
        :stroke-width="0.8 * k"
      />
      <text
        v-for="y in grid.ys"
        :key="'ty' + y"
        :x="view.minX + 4 * k"
        :y="-y - 3 * k"
        :font-size="font * 0.9"
        class="grid-label"
      >
        {{ fmt(y) }} m
      </text>
    </g>

    <!-- where moved pins came from -->
    <g class="moves">
      <g v-for="m in shownMoves" :key="'m' + m.n">
        <circle :cx="m.from.x" :cy="-m.from.y" :r="r * 0.55" class="ghost" :stroke-width="1.2 * k" :stroke-dasharray="`${2 * k} ${2 * k}`" />
        <line
          :x1="m.from.x"
          :y1="-m.from.y"
          :x2="m.to.x"
          :y2="-m.to.y"
          class="trail"
          :stroke-width="1.6 * k"
          :stroke-dasharray="m.kind === 'fallen' ? null : `${4 * k} ${3 * k}`"
        />
      </g>
    </g>

    <!-- pins -->
    <g v-for="p in ordered" :key="p.n" :class="['pin', { aim: aimSet.has(p.n), fallen: fallenSet.has(p.n), active: p.n === active }]">
      <circle v-if="aimSet.has(p.n)" :cx="p.x" :cy="-p.y" :r="r + 3.5 * k" class="ring" :stroke-width="1.6 * k" />
      <circle
        v-if="p.n === active"
        :cx="p.x"
        :cy="-p.y"
        :r="r + 5 * k"
        class="ring active-ring"
        :stroke-width="1.8 * k"
        :stroke-dasharray="`${3 * k} ${2.5 * k}`"
      />
      <circle :cx="p.x" :cy="-p.y" :r="r" class="disc" :stroke-width="(fallenSet.has(p.n) ? 2.2 : 1.4) * k" />
      <text :x="p.x" :y="-p.y + font * 0.36" :font-size="font" text-anchor="middle" class="num-label">{{ p.n }}</text>
    </g>
  </svg>
</template>

<style scoped>
.field-map {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 14px;
  background: var(--sky-50);
  box-shadow: inset 0 0 0 1px var(--sky-200);
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
}
.field-map.editable {
  touch-action: none;
  cursor: crosshair;
}
.grid line {
  stroke: var(--sky-200);
}
.grid line.axis {
  stroke: var(--sky-300);
}
.grid-label {
  fill: var(--ink-2);
  font-weight: 600;
}
.ghost {
  fill: none;
  stroke: var(--ink-3);
}
.trail {
  stroke: var(--navy);
  stroke-linecap: round;
}
.disc {
  fill: var(--white);
  stroke: var(--navy);
}
.num-label {
  fill: var(--navy);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.ring {
  fill: none;
  stroke: var(--navy);
}
.pin.fallen .disc {
  fill: var(--sky);
}
.pin.aim .disc {
  fill: var(--navy);
}
.pin.aim .num-label {
  fill: var(--white);
}
</style>
