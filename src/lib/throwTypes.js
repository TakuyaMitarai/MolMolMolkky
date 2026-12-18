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
