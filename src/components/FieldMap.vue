<script setup>
// Top-down map of the 12 skittles in ground coordinates (metres, throwing
// position at (0, 0), +y away from the thrower).
//
// Zoom: the +/− buttons, a two-finger pinch or the mouse wheel; drag on empty
// ground to pan once zoomed in. Pins are drawn to scale (a skittle is 59 mm
// across); zoomed out they never get smaller than `minPinPx` on screen, so they
// stay easy to tap, and from the zoom where the real size is bigger they are
// exactly to scale.
//
// `rays` draws a straight line from the throwing position (0, 0) to each of
// those pins (the pins picked as fallen, or the aimed pins).
//
// `bounds` (metres) lets the map slide beyond the pins from the start, at the
// same scale — e.g. 15 m ahead and 15 m to each side — so a pin can be put
// wherever it landed. Dragging a pin to the edge slides the map along with it.
//
// Picking: `selected` pins are drawn filled (the pins chosen as fallen), `ring`
// pins get a ring (a candidate's target); a tap on a pin emits pick.
//
// Editing (`editable`): pins listed in `movable` can be dragged straight away;
// a tap on empty ground moves the `active` pin there. When `fallen` is given,
// only fallen pins are tinted — other movable pins keep their plain look.
// While dragging, the position is sent at most once per animation frame (the
// parent slides the pin there without passing through other pins). Emits
//   pick({ n })          a pin was tapped
//   place({ n, x, y })   a pin was dragged (n) or the ground was tapped (n = null)
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { PIN_RADIUS, MOLKKAARI_LENGTH, THROW_ZONE } from '../lib/field.js'

const props = defineProps({
  pins: { type: Array, required: true }, // [{ n, x, y }]
  view: { type: Object, required: true }, // base viewport { minX, maxX, minY, maxY } (m)
  highlight: { type: Array, default: () => [] }, // drawn solid navy with a ring (a target)
  selected: { type: Array, default: () => [] }, // drawn solid navy (picked)
  ring: { type: Array, default: () => [] }, // a ring only (a candidate's target)
  rays: { type: Array, default: () => [] }, // a line from the throwing position to each of these pins
  minPinPx: { type: Number, default: 9 }, // smallest pin radius on screen (bigger to tap)
  fallen: { type: Array, default: () => [] }, // drawn sky (the pins that fell)
  active: { type: Number, default: null },
  movable: { type: Array, default: () => [] },
  moves: { type: Array, default: () => [] }, // [{ n, kind, from, to }]
  editable: { type: Boolean, default: false },
  bounds: { type: Object, default: null }, // area the map can slide over (m); null = only when zoomed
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
  stopEdge()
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
    if (zoom.value === 1 && !props.bounds) center.value = null
  }
)

// where the view may go: the base view, widened to `bounds` when given
const panArea = computed(() => {
  const v = props.view
  const b = props.bounds
  if (!b) return v
  return {
    minX: Math.min(v.minX, b.minX),
    maxX: Math.max(v.maxX, b.maxX),
    minY: Math.min(v.minY, b.minY),
    maxY: Math.max(v.maxY, b.maxY),
  }
})
const canPan = computed(() => zoom.value > 1 || !!props.bounds)
// the view is somewhere other than the starting one (zoomed or slid)
const moved = computed(() => zoom.value > 1 || center.value != null)

function clampCenter(c, z) {
  const w = baseW.value / z
  const h = baseH.value / z
  const a = panArea.value
  return {
    x: Math.min(a.maxX - w / 2, Math.max(a.minX + w / 2, c.x)),
    y: Math.min(a.maxY - h / 2, Math.max(a.minY + h / 2, c.y)),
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
const curCenter = () => ({ x: eff.value.minX + eff.value.w / 2, y: eff.value.minY + eff.value.h / 2 })
const k = computed(() => eff.value.w / widthPx.value) // metres per CSS pixel

// pins to scale (59 mm), but never smaller than minPinPx on screen
const rPx = computed(() => Math.max(props.minPinPx, PIN_RADIUS / k.value))
const r = computed(() => rPx.value * k.value)
const font = computed(() => Math.min(40, Math.max(10, rPx.value * 0.95)) * k.value)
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
  center.value = nz === 1 && !props.bounds ? null : clampCenter(c, nz)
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
  if (nz === 1 && !props.bounds) return zoomReset()
  // from the starting view, zoom in on the focus; once zoomed or slid, keep the current centre
  const c = center.value == null ? focus.value : curCenter()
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

// grid: 1 m lines a little darker, 50 cm and 10 cm lines lighter, all shown
// from the start (a level is left out only when its lines would be closer than
// MIN_GRID_PX on screen, far zoomed out)
const MIN_GRID_PX = 6
const grid = computed(() => {
  const e = eff.value
  const px = (m) => m / k.value
  const step = px(0.1) >= MIN_GRID_PX ? 0.1 : px(0.5) >= MIN_GRID_PX ? 0.5 : 1
  const levelOf = (v) => {
    const cm = Math.round(v * 100)
    return cm % 100 === 0 ? 'm' : cm % 50 === 0 ? 'half' : 'tenth'
  }
  const lines = (lo, hi) => {
    const out = []
    for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + 1e-9; i++) {
      const v = +(i * step).toFixed(2)
      out.push({ v, level: levelOf(v) })
    }
    return out
  }
  const xs = lines(e.minX, e.maxX)
  const ys = lines(e.minY, e.maxY)
  // labels: every 50 cm while that leaves room, otherwise every metre
  const every = e.w > 2.2 || px(0.5) < 40 ? 1 : 0.5
  const on = (v) => Math.abs(v / every - Math.round(v / every)) < 1e-6
  const labelled = ys.map((l) => l.v).filter(on)
  // x labels along the bottom, kept clear of the y labels on the left
  const labelledX = xs.map((l) => l.v).filter((x) => on(x) && (x - e.minX) / k.value > 44)
  return { xs, ys, labelled, labelledX }
})
const GRID_WIDTH = { tenth: 0.8, half: 0.9, m: 1, axis: 1.8 }
const GRID_RANK = { tenth: 0, half: 1, m: 2, axis: 3 }
// lighter lines first, so the darker ones are drawn over them where they cross
const gridLines = computed(() => {
  const e = eff.value
  const out = []
  for (const l of grid.value.ys) out.push({ key: 'y' + l.v, cls: l.level, x1: e.minX, x2: e.maxX, y1: -l.v, y2: -l.v })
  for (const l of grid.value.xs) {
    const cls = l.v === 0 ? 'axis' : l.level
    out.push({ key: 'x' + l.v, cls, x1: l.v, x2: l.v, y1: -e.maxY, y2: -e.minY })
  }
  for (const l of out) l.w = GRID_WIDTH[l.cls]
  return out.sort((a, b) => GRID_RANK[a.cls] - GRID_RANK[b.cls])
})
const fmtX = (x) => (Math.abs(x) < 1e-6 ? '0' : `${x > 0 ? '右' : '左'}${fmt(Math.abs(x))} m`)

const hiSet = computed(() => new Set(props.highlight))
const selSet = computed(() => new Set(props.selected))
const ringSet = computed(() => new Set([...props.ring, ...props.highlight]))
const fallenSet = computed(() => new Set(props.fallen))
const movableSet = computed(() => new Set(props.movable))
const ordered = computed(() => {
  const rank = (p) => (p.n === props.active ? 4 : hiSet.value.has(p.n) || selSet.value.has(p.n) ? 3 : movableSet.value.has(p.n) ? 2 : fallenSet.value.has(p.n) ? 1 : 0)
  return [...props.pins].sort((a, b) => rank(a) - rank(b) || a.n - b.n)
})
const shownMoves = computed(() => props.moves.filter((m) => Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) > 0.02))
// lines from the throwing position, ending at the pin's edge
const rayLines = computed(() =>
  props.rays
    .map((n) => props.pins.find((p) => p.n === n))
    .filter(Boolean)
    .map((p) => {
      const d = Math.hypot(p.x, p.y) || 1
      const stop = Math.max(0, d - r.value)
      return { n: p.n, x: (p.x / d) * stop, y: (p.y / d) * stop }
    })
)

// ----- pointers: drag a pin, pan, pinch, tap -----
const pointers = new Map()
let gesture = null // { mode: 'pin'|'pan'|'tap'|'pinch', ... }

// screen → ground, from the current view (the svg keeps the view's aspect
// ratio, so this stays right even before the DOM catches up with a slide)
function toWorld(clientX, clientY) {
  const rect = svgEl.value.getBoundingClientRect()
  const e = eff.value
  return {
    x: e.minX + ((clientX - rect.left) / (rect.width || 1)) * e.w,
    y: e.maxY - ((clientY - rect.top) / (rect.height || 1)) * e.h,
  }
}

// a pin dragged near the edge slides the map (up to 8 px a frame)
const EDGE = 32
let edgeRaf = 0
let lastClient = null
function edgeVelocity(x, y) {
  const rect = svgEl.value.getBoundingClientRect()
  const f = (d) => Math.min(1, Math.max(0, (EDGE - d) / EDGE))
  const left = f(x - rect.left)
  const right = f(rect.right - x)
  const top = f(y - rect.top)
  const bottom = f(rect.bottom - y)
  return { vx: right - left, vy: top - bottom } // top of the map = farther away (+y)
}
// one frame of a drag: slide the map if the finger is at its edge, then send
// where the pin should go (once per frame, however many pointer events came)
function edgeTick() {
  edgeRaf = 0
  if (!gesture || gesture.mode !== 'pin' || !lastClient) return
  const { vx, vy } = canPan.value ? edgeVelocity(lastClient.x, lastClient.y) : { vx: 0, vy: 0 }
  if (vx || vy) {
    const step = 8 * k.value
    const c = curCenter()
    center.value = clampCenter({ x: c.x + vx * step, y: c.y + vy * step }, zoom.value)
  }
  const pt = toWorld(lastClient.x, lastClient.y)
  emit('place', { n: gesture.n, x: pt.x, y: pt.y })
  // keep going while the map is sliding; otherwise wait for the next pointer move
  if (vx || vy) edgeRaf = requestAnimationFrame(edgeTick)
}
function stopEdge() {
  if (edgeRaf) cancelAnimationFrame(edgeRaf)
  edgeRaf = 0
  lastClient = null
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
    lastClient = { x: e.clientX, y: e.clientY }
    if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeTick)
  } else if (gesture.mode === 'tap' && Math.hypot(dx, dy) > 6 && canPan.value) {
    gesture.mode = 'pan'
  }
  if (gesture.mode === 'pan') {
    const kk = k.value
    center.value = clampCenter({ x: gesture.cx - dx * kk, y: gesture.cy + dy * kk }, zoom.value)
  }
}
function onUp(e) {
  pointers.delete(e.pointerId)
  // the last position of a drag is never dropped
  if (gesture?.mode === 'pin' && gesture.moved && lastClient) {
    const pt = toWorld(lastClient.x, lastClient.y)
    emit('place', { n: gesture.n, x: pt.x, y: pt.y })
  }
  stopEdge()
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
  stopEdge()
  gesture = null
}

const fmt = (v) => (Math.round(v * 10) / 10).toString()
</script>

<template>
  <div ref="wrapEl" class="map-wrap">
    <svg
      ref="svgEl"
      :class="['field-map', { editable, zoomed: zoom > 1, slidable: !!bounds }]"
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
          v-for="l in gridLines"
          :key="l.key"
          :x1="l.x1"
          :x2="l.x2"
          :y1="l.y1"
          :y2="l.y2"
          :stroke-width="l.w * k"
          :class="l.cls"
        />
        <text v-for="y in grid.labelled" :key="'ty' + y" :x="eff.minX + 4 * k" :y="-y - 3 * k" :font-size="small" class="grid-label">
          {{ fmt(y) }} m
        </text>
        <text v-for="x in grid.labelledX" :key="'tx' + x" :x="x + 3 * k" :y="-eff.minY - 5 * k" :font-size="small" class="grid-label">
          {{ fmtX(x) }}
        </text>
      </g>

      <!-- the mölkkaari at (0, 0); the right 54 cm, where throws are released, drawn solid -->
      <g class="kaari">
        <rect :x="-MOLKKAARI_LENGTH / 2" :y="-0.03" :width="MOLKKAARI_LENGTH" :height="0.06" class="plank" :stroke-width="1 * k" />
        <line :x1="THROW_ZONE.minX" :x2="THROW_ZONE.maxX" :y1="0" :y2="0" class="zone" :stroke-width="3 * k" />
      </g>

      <g class="rays">
        <line
          v-for="l in rayLines"
          :key="'r' + l.n"
          :x1="0"
          :y1="0"
          :x2="l.x"
          :y2="-l.y"
          class="ray"
          :stroke-width="1.4 * k"
        />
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
        :class="[
          'pin',
          {
            hi: hiSet.has(p.n) || selSet.has(p.n),
            fallen: fallenSet.has(p.n),
            movable: editable && movableSet.has(p.n) && (!fallenSet.size || fallenSet.has(p.n)),
            locked: editable && !movableSet.has(p.n),
          },
        ]"
      >
        <circle v-if="ringSet.has(p.n)" :cx="p.x" :cy="-p.y" :r="r + 3.5 * k" class="ring" :stroke-width="1.6 * k" />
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
      <button v-if="moved" type="button" class="z-btn" aria-label="元の表示に戻す" @click="zoomReset">
        <AppIcon name="fit" :size="18" />
      </button>
      <span v-if="zoom > 1" class="z-level num">×{{ zoom.toFixed(1) }}</span>
    </div>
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
.grid line.tenth {
  stroke: var(--sky-100);
}
.grid line.half {
  stroke: var(--sky-300);
}
.grid line.m {
  stroke: var(--sky);
}
.grid line.axis {
  stroke: var(--sky);
}
.grid-label {
  fill: var(--ink-2);
  font-weight: 600;
}
.plank {
  fill: var(--sky-200);
  stroke: var(--navy);
}
.zone {
  stroke: var(--navy);
  stroke-linecap: round;
}
.ray {
  stroke: var(--navy);
  stroke-linecap: round;
  opacity: 0.55;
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
  align-self: center;
  padding: 2px 6px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--navy);
  background: rgba(255, 255, 255, 0.85);
}
</style>
