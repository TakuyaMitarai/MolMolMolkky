<script setup>
// Top-down map of the 12 skittles in ground coordinates (metres, throwing
// position at (0, 0), +y away from the thrower).
//
// Zoom: the +/− buttons, a two-finger pinch or the mouse wheel; drag on empty
// ground to pan once zoomed in. Pins grow with the zoom (up to their real
// spacing) so they stay readable without covering each other more than needed.
//
// Editing (`editable`): pins listed in `movable` can be dragged straight away;
// a tap on empty ground moves the `active` pin there. Emits
//   pick({ n })          a pin was tapped
//   place({ n, x, y })   a pin was dragged (n) or the ground was tapped (n = null)
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { PIN_SPACING } from '../lib/field.js'

const props = defineProps({
  pins: { type: Array, required: true }, // [{ n, x, y }]
  view: { type: Object, required: true }, // base viewport { minX, maxX, minY, maxY } (m)
  highlight: { type: Array, default: () => [] }, // drawn solid navy (a target)
  fallen: { type: Array, default: () => [] }, // drawn sky (the pins that fell)
  active: { type: Number, default: null },
  movable: { type: Array, default: () => [] },
  moves: { type: Array, default: () => [] }, // [{ n, kind, from, to }]
  editable: { type: Boolean, default: false },
  label: { type: String, default: 'スキットルの位置' },
})
const emit = defineEmits(['pick', 'place'])

const MAX_ZOOM = 12
const wrapEl = ref(null)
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
  svgEl.value.addEventListener('wheel', onWheel, { passive: false })
})
onBeforeUnmount(() => {
  ro?.disconnect()
  svgEl.value?.removeEventListener('wheel', onWheel)
})

// ----- zoom & pan -----
const zoom = ref(1)
const center = ref(null) // { x, y } in metres; null = centre of the base view
const baseW = computed(() => props.view.maxX - props.view.minX)
const baseH = computed(() => props.view.maxY - props.view.minY)
watch(
  () => [props.view.minX, props.view.maxX, props.view.minY, props.view.maxY],
  () => {
    if (zoom.value === 1) center.value = null
  }
)

function clampCenter(c, z) {
  const w = baseW.value / z
  const h = baseH.value / z
  const v = props.view
  return {
    x: Math.min(v.maxX - w / 2, Math.max(v.minX + w / 2, c.x)),
    y: Math.min(v.maxY - h / 2, Math.max(v.minY + h / 2, c.y)),
  }
}
const eff = computed(() => {
  const z = zoom.value
  const w = baseW.value / z
  const h = baseH.value / z
  const c = center.value ?? { x: (props.view.minX + props.view.maxX) / 2, y: (props.view.minY + props.view.maxY) / 2 }
  return { minX: c.x - w / 2, maxX: c.x + w / 2, minY: c.y - h / 2, maxY: c.y + h / 2, w, h }
})
const viewBox = computed(() => `${eff.value.minX} ${-eff.value.maxY} ${eff.value.w} ${eff.value.h}`)
const k = computed(() => eff.value.w / widthPx.value) // metres per CSS pixel

// pin size follows the zoom: about half the rack spacing, 9–22 px
const rPx = computed(() => Math.min(22, Math.max(9, (0.48 * PIN_SPACING) / k.value)))
const r = computed(() => rPx.value * k.value)
const font = computed(() => Math.max(10, rPx.value * 0.95) * k.value)
const small = computed(() => 10.5 * k.value)

/** Zoom to `z`, keeping the ground point under the screen fraction (fx, fy) in place. */
function zoomAt(z, fx = 0.5, fy = 0.5) {
  const nz = Math.min(MAX_ZOOM, Math.max(1, z))
  const e = eff.value
  const wx = e.minX + fx * e.w
  const wy = e.maxY - fy * e.h
  const w = baseW.value / nz
  const h = baseH.value / nz
  const c = { x: wx - fx * w + w / 2, y: wy + fy * h - h / 2 }
  zoom.value = nz
  center.value = nz === 1 ? null : clampCenter(c, nz)
}
// what the +/− buttons zoom toward: the active pin, the pins that can move,
// the highlighted target, or else all the pins
const focus = computed(() => {
  const by = (ns) => props.pins.filter((p) => ns.includes(p.n))
  const pick = props.active != null ? by([props.active]) : props.movable.length ? by(props.movable) : props.highlight.length ? by(props.highlight) : props.pins
  const list = pick.length ? pick : props.pins
  return {
    x: list.reduce((a, p) => a + p.x, 0) / list.length,
    y: list.reduce((a, p) => a + p.y, 0) / list.length,
  }
})
function zoomButton(factor) {
  const nz = Math.min(MAX_ZOOM, Math.max(1, zoom.value * factor))
  if (nz === 1) return zoomReset()
  // from the full view, zoom in on the focus; once zoomed, keep the current centre
  const c = zoom.value === 1 ? focus.value : { x: eff.value.minX + eff.value.w / 2, y: eff.value.minY + eff.value.h / 2 }
  zoom.value = nz
  center.value = clampCenter(c, nz)
}
function zoomIn() {
  zoomButton(1.6)
}
function zoomOut() {
  zoomButton(1 / 1.6)
}
function zoomReset() {
  zoom.value = 1
  center.value = null
}
function onWheel(e) {
  e.preventDefault()
  const rect = svgEl.value.getBoundingClientRect()
  zoomAt(zoom.value * Math.exp(-e.deltaY * 0.002), (e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height)
}

// grid: 1 m, 50 cm or 10 cm depending on the zoom
const grid = computed(() => {
  const e = eff.value
  const step = e.w > 2.2 ? 1 : e.w > 0.9 ? 0.5 : 0.1
  const every = step === 0.1 ? 0.5 : step
  const xs = []
  const ys = []
  for (let x = Math.ceil(e.minX / step) * step; x <= e.maxX + 1e-9; x += step) xs.push(+x.toFixed(2))
  for (let y = Math.ceil(e.minY / step) * step; y <= e.maxY + 1e-9; y += step) ys.push(+y.toFixed(2))
  const labelled = ys.filter((y) => Math.abs(y / every - Math.round(y / every)) < 1e-6)
  return { xs, ys, labelled }
})

const hiSet = computed(() => new Set(props.highlight))
const fallenSet = computed(() => new Set(props.fallen))
const movableSet = computed(() => new Set(props.movable))
const ordered = computed(() => {
  const rank = (p) => (p.n === props.active ? 4 : hiSet.value.has(p.n) ? 3 : movableSet.value.has(p.n) ? 2 : fallenSet.value.has(p.n) ? 1 : 0)
  return [...props.pins].sort((a, b) => rank(a) - rank(b) || a.n - b.n)
})
const shownMoves = computed(() => props.moves.filter((m) => Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) > 0.02))

// ----- pointers: drag a pin, pan, pinch, tap -----
const pointers = new Map()
let gesture = null // { mode: 'pin'|'pan'|'tap'|'pinch', ... }

function toWorld(clientX, clientY) {
  const ctm = svgEl.value.getScreenCTM()
  if (!ctm) return { x: 0, y: 0 }
  const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse())
  return { x: p.x, y: -p.y }
}
function nearest(pt, list, within) {
  let best = null
  let bd = Infinity
  for (const p of list) {
    const d = Math.hypot(p.x - pt.x, p.y - pt.y)
    if (d < bd) {
      bd = d
      best = p
    }
  }
  return best && bd <= within ? best : null
}
function onDown(e) {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  svgEl.value.setPointerCapture?.(e.pointerId)
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    gesture = { mode: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), z0: zoom.value }
    return
  }
  if (pointers.size > 2) return
  const pt = toWorld(e.clientX, e.clientY)
  const movablePins = props.editable ? props.pins.filter((p) => movableSet.value.has(p.n)) : []
  const grab = nearest(pt, movablePins, r.value * 1.8)
  if (grab) {
    gesture = { mode: 'pin', n: grab.n, x0: e.clientX, y0: e.clientY, moved: false }
    emit('pick', { n: grab.n })
  } else {
    gesture = { mode: 'tap', x0: e.clientX, y0: e.clientY, cx: eff.value.minX + eff.value.w / 2, cy: eff.value.minY + eff.value.h / 2 }
  }
}
function onMove(e) {
  if (!pointers.has(e.pointerId) || !gesture) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (gesture.mode === 'pinch' && pointers.size >= 2) {
    const [a, b] = [...pointers.values()]
    const d = Math.hypot(a.x - b.x, a.y - b.y)
    const rect = svgEl.value.getBoundingClientRect()
    const mx = ((a.x + b.x) / 2 - rect.left) / rect.width
    const my = ((a.y + b.y) / 2 - rect.top) / rect.height
    zoomAt(gesture.z0 * (d / (gesture.d0 || 1)), mx, my)
    return
  }
  const dx = e.clientX - gesture.x0
  const dy = e.clientY - gesture.y0
  if (gesture.mode === 'pin') {
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return
    gesture.moved = true
    const pt = toWorld(e.clientX, e.clientY)
    emit('place', { n: gesture.n, x: pt.x, y: pt.y })
  } else if (gesture.mode === 'tap' && Math.hypot(dx, dy) > 6 && zoom.value > 1) {
    gesture.mode = 'pan'
  }
  if (gesture.mode === 'pan') {
    const kk = k.value
    center.value = clampCenter({ x: gesture.cx - dx * kk, y: gesture.cy + dy * kk }, zoom.value)
  }
}
function onUp(e) {
  pointers.delete(e.pointerId)
  if (!gesture) return
  if (gesture.mode === 'pinch') {
    if (pointers.size === 0) gesture = null
    return
  }
  if (gesture.mode === 'tap') {
    const pt = toWorld(e.clientX, e.clientY)
    const hit = nearest(pt, props.pins, r.value * 1.4)
    if (hit && !props.editable) emit('pick', { n: hit.n })
    else if (props.editable) emit('place', { n: null, x: pt.x, y: pt.y })
  }
  gesture = null
}
function onCancel(e) {
  pointers.delete(e.pointerId)
  gesture = null
}

const fmt = (v) => (Math.round(v * 10) / 10).toString()
</script>

<template>
  <div ref="wrapEl" class="map-wrap">
    <svg
      ref="svgEl"
      :class="['field-map', { editable, zoomed: zoom > 1 }]"
      :viewBox="viewBox"
      :style="{ aspectRatio: `${baseW} / ${baseH}` }"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="label"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onCancel"
    >
      <g class="grid">
        <line
          v-for="x in grid.xs"
          :key="'x' + x"
          :x1="x"
          :x2="x"
          :y1="-eff.maxY"
          :y2="-eff.minY"
          :stroke-width="(x === 0 ? 1.2 : 0.8) * k"
          :class="{ axis: x === 0 }"
        />
        <line v-for="y in grid.ys" :key="'y' + y" :x1="eff.minX" :x2="eff.maxX" :y1="-y" :y2="-y" :stroke-width="0.8 * k" />
        <text v-for="y in grid.labelled" :key="'ty' + y" :x="eff.minX + 4 * k" :y="-y - 3 * k" :font-size="small" class="grid-label">
          {{ fmt(y) }} m
        </text>
      </g>

      <g class="moves">
        <g v-for="m in shownMoves" :key="'m' + m.n">
          <circle
            :cx="m.from.x"
            :cy="-m.from.y"
            :r="r * 0.55"
            class="ghost"
            :stroke-width="1.2 * k"
            :stroke-dasharray="`${2 * k} ${2 * k}`"
          />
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

      <g
        v-for="p in ordered"
        :key="p.n"
        :class="['pin', { hi: hiSet.has(p.n), fallen: fallenSet.has(p.n), movable: editable && movableSet.has(p.n), locked: editable && !movableSet.has(p.n) }]"
      >
        <circle v-if="hiSet.has(p.n)" :cx="p.x" :cy="-p.y" :r="r + 3.5 * k" class="ring" :stroke-width="1.6 * k" />
        <circle
          v-if="p.n === active"
          :cx="p.x"
          :cy="-p.y"
          :r="r + 5 * k"
          class="ring"
          :stroke-width="1.8 * k"
          :stroke-dasharray="`${3 * k} ${2.5 * k}`"
        />
        <circle :cx="p.x" :cy="-p.y" :r="r" class="disc" :stroke-width="(fallenSet.has(p.n) ? 2.2 : 1.4) * k" />
        <text :x="p.x" :y="-p.y + font * 0.36" :font-size="font" text-anchor="middle" class="num-label">{{ p.n }}</text>
      </g>
    </svg>

    <div class="zoom" role="group" aria-label="地図の拡大">
      <button type="button" class="z-btn" aria-label="拡大" :disabled="zoom >= MAX_ZOOM" @click="zoomIn">
        <AppIcon name="plus" :size="18" />
      </button>
      <button type="button" class="z-btn" aria-label="縮小" :disabled="zoom <= 1" @click="zoomOut">
        <AppIcon name="minus" :size="18" />
      </button>
      <button v-if="zoom > 1" type="button" class="z-btn" aria-label="全体を表示" @click="zoomReset">
        <AppIcon name="fit" :size="18" />
      </button>
    </div>
    <span v-if="zoom > 1" class="z-level num">×{{ zoom.toFixed(1) }}</span>
  </div>
</template>

<style scoped>
.map-wrap {
  position: relative;
}
.field-map {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 14px;
  background: var(--sky-50);
  box-shadow: inset 0 0 0 1px var(--sky-200);
  /* one finger scrolls the page past a plain map; pinch still reaches us */
  touch-action: pan-y;
  user-select: none;
  -webkit-user-select: none;
}
.field-map.editable,
.field-map.zoomed {
  touch-action: none;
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
.pin.fallen .disc,
.pin.movable .disc {
  fill: var(--sky);
}
.pin.locked .disc {
  stroke: var(--ink-3);
}
.pin.locked .num-label {
  fill: var(--ink-2);
}
.pin.hi .disc {
  fill: var(--navy);
}
.pin.hi .num-label {
  fill: var(--white);
}
.zoom {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.z-btn {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--white);
  color: var(--navy);
  box-shadow: 0 1px 3px rgba(29, 53, 87, 0.2);
}
.z-btn:disabled {
  color: var(--ink-3);
}
.z-btn:active:not(:disabled) {
  background: var(--sky-100);
}
.z-level {
  position: absolute;
  left: 8px;
  bottom: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--navy);
  background: rgba(255, 255, 255, 0.85);
}
</style>
