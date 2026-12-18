// Bring saved (localStorage) and imported (CSV) data up to the current rules:
//   - 飛ばし is now 低弾道飛ばし (and 高弾道飛ばし is a new default type)
//   - a coordinate record's success follows coordSuccess: a 一品狙い that
//     brought down other pins too is a failure
// Every function reports whether it changed anything, so the store can save.

import { normalizeTypeName, LOW_FLY, HIGH_FLY, LEGACY_FLY } from './throwTypes.js'
import { coordSuccess } from './field.js'
import { createThrowType } from './models.js'

/** One throw record, in place. Returns true when it changed. */
export function normalizeRecord(r) {
  if (!r) return false
  let changed = false
  const name = normalizeTypeName(r.throwTypeName)
  if (name !== r.throwTypeName) {
    r.throwTypeName = name
    changed = true
  }
  if (r.distanceSource === 'coord' && Array.isArray(r.fallen) && Array.isArray(r.aim?.pins) && r.aim.pins.length) {
    const ok = coordSuccess({
      aimPins: r.aim.pins,
      fallen: r.fallen,
      score: Number(r.score) || 0,
      throwTypeName: r.throwTypeName,
    })
    if (ok !== r.isSuccessful) {
      r.isSuccessful = ok
      changed = true
    }
  }
  return changed
}

/** A game's turns, in place: detail names, and success copied from the linked record. */
export function migrateGame(game, recordsById = new Map()) {
  if (!game?.teams) return false
  let changed = false
  for (const team of game.teams) {
    for (const turn of team.turnHistory ?? []) {
      const d = turn.details
      if (!d) continue
      const name = normalizeTypeName(d.throwTypeName)
      if (name !== d.throwTypeName) {
        d.throwTypeName = name
        changed = true
      }
      const rec = turn.throwRecordId ? recordsById.get(turn.throwRecordId) : null
      if (rec && rec.isSuccessful !== d.isSuccessful) {
        d.isSuccessful = rec.isSuccessful
        changed = true
      }
    }
  }
  return changed
}

/**
 * The throw type list: 飛ばし renamed to 低弾道飛ばし (same id, same place),
 * 高弾道飛ばし right after it, ふわ投げ kept. Returns { list, changed }.
 */
export function ensureThrowTypes(types) {
  const list = types.map((t) => ({ ...t }))
  let changed = false
  const has = (name) => list.some((t) => t.name === name)

  const legacy = list.findIndex((t) => t.name === LEGACY_FLY)
  if (legacy >= 0) {
    if (has(LOW_FLY)) list.splice(legacy, 1)
    else list[legacy].name = LOW_FLY
    changed = true
  }
  if (!has(LOW_FLY)) {
    list.splice(Math.min(2, list.length), 0, createThrowType(LOW_FLY, { isDefault: true }))
    changed = true
  }
  if (!has(HIGH_FLY)) {
    const at = list.findIndex((t) => t.name === LOW_FLY) + 1
    list.splice(at, 0, createThrowType(HIGH_FLY, { isDefault: true }))
    changed = true
  }
  if (!has('ふわ投げ')) {
    list.push(createThrowType('ふわ投げ', { isDefault: true }))
    changed = true
  }
  return { list, changed }
}

/** Everything the store keeps. Returns true when anything changed. */
export function migrateAll({ users = [], currentGame = null, gameHistory = [] }) {
  let changed = false
  const byId = new Map()
  for (const u of users) {
    for (const r of u.throwRecords ?? []) {
      if (normalizeRecord(r)) changed = true
      byId.set(r.id, r)
    }
  }
  for (const g of [currentGame, ...gameHistory]) {
    if (g && migrateGame(g, byId)) changed = true
  }
  return changed
}
