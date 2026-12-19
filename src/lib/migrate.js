// Bring saved (localStorage) and imported (CSV) data up to the current rules:
//   - 飛ばし is now 低弾道飛ばし (and 高弾道飛ばし is a new default type)
//   - a coordinate record's success follows coordSuccess: a 一品狙い that
//     brought down other pins too is a failure
//   - ガシャ is a 12本狙い (schema 3): a success only when all 12 pins fell —
//     for a manual record, when it scored 12 (its score is the pin count)
//   - a record gets the whole field before its throw (fieldBefore), copied
//     from the game's turn when the record was saved without it
// Saved data carries a schema number; the one-off rewrites run only when
// coming from an older one, so later hand edits are left alone.
// Every function reports whether it changed anything, so the store can save.

export const SCHEMA = 3

import { normalizeTypeName, LOW_FLY, HIGH_FLY, LEGACY_FLY, GASHA, AIM_SINGLE, AIM_MULTI, AIM_BREAK, gashaSuccess } from './throwTypes.js'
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
  if (r.distanceSource === 'coord' && !r.aimKind) {
    // before aim kinds: ガシャ at all 12 pins was the opening, any other ガシャ a 複数ピン throw
    r.aimKind = r.throwTypeName !== GASHA ? AIM_SINGLE : r.aim?.pins?.length === 12 ? AIM_BREAK : AIM_MULTI
    changed = true
  }
  if (r.distanceSource === 'coord' && Array.isArray(r.fallen) && (r.aimKind === AIM_MULTI || r.aim?.pins?.length)) {
    const ok = coordSuccess({
      aimPins: r.aim?.pins ?? [],
      fallen: r.fallen,
      score: Number(r.score) || 0,
      throwTypeName: r.throwTypeName,
      aimKind: r.aimKind,
    })
    if (ok !== r.isSuccessful) {
      r.isSuccessful = ok
      changed = true
    }
  } else if (r.throwTypeName === GASHA) {
    const ok = gashaSuccess(r)
    if (ok !== r.isSuccessful) {
      r.isSuccessful = ok
      changed = true
    }
  }
  return changed
}

/** A record without fieldBefore gets it from its turn. Returns true when filled. */
function backfillField(turn, recordsById) {
  const rec = turn.throwRecordId ? recordsById.get(turn.throwRecordId) : null
  if (!rec || rec.fieldBefore || !Array.isArray(turn.fieldBefore) || !turn.fieldBefore.length) return false
  rec.fieldBefore = turn.fieldBefore.map((p) => ({ n: p.n, x: p.x, y: p.y }))
  return true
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
export function ensureThrowTypes(types, { renameLegacy = true } = {}) {
  const list = types.map((t) => ({ ...t }))
  let changed = false
  const has = (name) => list.some((t) => t.name === name)

  const legacy = renameLegacy ? list.findIndex((t) => t.name === LEGACY_FLY) : -1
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

/**
 * Everything the store keeps, coming from schema `from`. Returns true when
 * anything changed.
 */
export function migrateAll({ users = [], currentGame = null, gameHistory = [] }, from = 1) {
  let changed = false
  const byId = new Map()
  for (const u of users) {
    for (const r of u.throwRecords ?? []) {
      if (from < SCHEMA && normalizeRecord(r)) changed = true
      byId.set(r.id, r)
    }
  }
  for (const g of [currentGame, ...gameHistory]) {
    if (!g?.teams) continue
    if (from < SCHEMA && migrateGame(g, byId)) changed = true
    for (const team of g.teams) {
      for (const turn of team.turnHistory ?? []) if (backfillField(turn, byId)) changed = true
    }
  }
  return changed
}
