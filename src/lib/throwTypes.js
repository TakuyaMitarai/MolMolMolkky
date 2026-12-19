// Throw type names the logic depends on.
//
// 飛ばし was split in two: the old 飛ばし is the low one (the stick skims along
// the ground, so anything standing in its lane is hit first), and the new high
// one comes down on the pin from above, so nothing in front gets in its way.

export const GASHA = 'ガシャ'
export const LOW_FLY = '低弾道飛ばし'
export const HIGH_FLY = '高弾道飛ばし'
export const LEGACY_FLY = '飛ばし' // before the split = 低弾道飛ばし

/** Older names → current ones (飛ばし → 低弾道飛ばし). */
export function normalizeTypeName(name) {
  return name === LEGACY_FLY ? LOW_FLY : name
}

export const isFly = (name) => name === LOW_FLY || name === HIGH_FLY

export const SIDE_THROW = '横投げ'
/** The throw type every picker starts on: always 横投げ (never the last one chosen). */
export function defaultTypeName(types) {
  if (types?.some((t) => t.name === SIDE_THROW)) return SIDE_THROW
  return types?.find((t) => t.name !== GASHA)?.name ?? SIDE_THROW
}

// What a throw aimed at (demo records with coordinates; older records have none):
//   single  1本狙い（一品狙い） — one pin; success = that pin and nothing else fell
//   multi   複数ピン狙い — k pins (k ≥ 2) picked as the aim; success = exactly k
//           pins fell (k points). Older records have no aim and no success.
//   break   ガシャ — the first throw of a game at the starting rack
export const AIM_SINGLE = 'single'
export const AIM_MULTI = 'multi'
export const AIM_BREAK = 'break'

/**
 * How many pins a throw aimed at: 1 for a 1本狙い, k for a 複数ピン狙い, 12 for
 * ガシャ (it counts as a 12本狙い, under its own name); null when unknown
 * (an older 複数ピン record without its aim).
 */
export function aimSize(r) {
  if (r.throwTypeName === GASHA || r.aimKind === AIM_BREAK) return 12
  if (r.aimKind === AIM_MULTI) return r.aim?.pins?.length >= 2 ? r.aim.pins.length : null
  return 1
}

/** ガシャ is a 12本狙い: a success only when all 12 pins fell. A manual record knows only its score (the count). */
export function gashaSuccess(r) {
  return Array.isArray(r.fallen) ? r.fallen.length === 12 : Number(r.score) === 12
}

/** A throw counted in the hit rate (1本狙い only): not ガシャ, not a 複数ピン throw. */
export function isRated(r) {
  return r.throwTypeName !== GASHA && r.aimKind !== AIM_MULTI && r.aimKind !== AIM_BREAK
}
