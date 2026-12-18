// Single-CSV serialization for users + their throw records (RFC4180-ish).
// Columns: name,registrationDate,recordDate,throwTypeName,distance,score,isSuccessful,notes,
//          matchId,matchDate,gameNumber (empty for practice records),
//          distanceSource,aimPins,aimX,aimY,fallen,moves (coordinates; empty for the
//          older manual records). Files written before a column existed still load.
// Coordinates are ground metres with the throwing position at (0, 0).
//   aimPins / fallen: pin numbers separated by spaces ("3 4 10")
//   moves: "n:kind:x0,y0>x1,y1" joined by ";" — kind f = fallen, p = pushed
//   fieldBefore: every pin before the throw, "n:x,y" joined by ";"
//   aimKind: single (一品狙い) / multi (複数ピン, no aim) / break (ガシャ)
// A user with no throws is written as one row with empty recordDate onward,
// so registered-but-unused players survive an export/import round-trip.

import { uuid, deepClone } from './models.js'
import { moveOf } from './field.js'
import { normalizeRecord } from './migrate.js'

const HEADER = [
  'name',
  'registrationDate',
  'recordDate',
  'throwTypeName',
  'distance',
  'score',
  'isSuccessful',
  'notes',
  'matchId',
  'matchDate',
  'gameNumber',
  'distanceSource',
  'aimPins',
  'aimX',
  'aimY',
  'fallen',
  'moves',
  'fieldBefore',
  'aimKind',
]
const EMPTY_TAIL = HEADER.length - 2

function encodeMoves(moves) {
  if (!Array.isArray(moves) || !moves.length) return ''
  return moves
    .map((m) => `${m.n}:${m.kind === 'fallen' ? 'f' : 'p'}:${m.from.x},${m.from.y}>${m.to.x},${m.to.y}`)
    .join(';')
}

function decodeMoves(text) {
  if (!text) return null
  const out = []
  for (const part of text.split(';')) {
    const m = part.trim().match(/^(\d+):([fp]):(-?[\d.]+),(-?[\d.]+)>(-?[\d.]+),(-?[\d.]+)$/)
    if (!m) continue
    const from = { x: Number(m[3]), y: Number(m[4]) }
    const to = { x: Number(m[5]), y: Number(m[6]) }
    out.push({ n: Number(m[1]), kind: m[2] === 'f' ? 'fallen' : 'pushed', from, to, ...moveOf(from, to) })
  }
  return out.length ? out : null
}

function encodeField(field) {
  if (!Array.isArray(field) || !field.length) return ''
  return field.map((p) => `${p.n}:${p.x},${p.y}`).join(';')
}

function decodeField(text) {
  if (!text) return null
  const out = []
  for (const part of text.split(';')) {
    const m = part.trim().match(/^(\d+):(-?[\d.]+),(-?[\d.]+)$/)
    if (m) out.push({ n: Number(m[1]), x: Number(m[2]), y: Number(m[3]) })
  }
  return out.length ? out.sort((a, b) => a.n - b.n) : null
}

const pinList = (text) =>
  text
    ? text
        .split(/\s+/)
        .filter(Boolean)
        .map(Number)
    : null

function escapeField(value) {
  const s = value == null ? '' : String(value)
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"'
  }
  return s
}

export function serializeCsv(users) {
  const lines = [HEADER.join(',')]
  for (const user of users) {
    if (user.throwRecords.length === 0) {
      lines.push(
        [escapeField(user.name), escapeField(user.registrationDate), ...Array(EMPTY_TAIL).fill('')].join(',')
      )
      continue
    }
    for (const r of user.throwRecords) {
      lines.push(
        [
          escapeField(user.name),
          escapeField(user.registrationDate),
          escapeField(r.date),
          escapeField(r.throwTypeName),
          escapeField(r.distance),
          escapeField(r.score),
          escapeField(r.isSuccessful),
          escapeField(r.notes),
          escapeField(r.matchId),
          escapeField(r.matchDate),
          escapeField(r.gameNumber),
          escapeField(r.distanceSource),
          escapeField(r.aim ? r.aim.pins.join(' ') : ''),
          escapeField(r.aim ? r.aim.x : ''),
          escapeField(r.aim ? r.aim.y : ''),
          escapeField(Array.isArray(r.fallen) ? r.fallen.join(' ') : ''),
          escapeField(encodeMoves(r.moves)),
          escapeField(encodeField(r.fieldBefore)),
          escapeField(r.aimKind ?? ''),
        ].join(',')
      )
    }
  }
  return lines.join('\n') + '\n'
}

// Minimal RFC4180 parser that handles quoted fields with embedded commas/quotes/newlines.
function parseRows(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  let i = 0
  const n = text.length

  while (i < n) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += c
      i += 1
      continue
    }
    if (c === '"') {
      inQuotes = true
      i += 1
      continue
    }
    if (c === ',') {
      row.push(field)
      field = ''
      i += 1
      continue
    }
    if (c === '\n' || c === '\r') {
      // handle CRLF
      if (c === '\r' && text[i + 1] === '\n') i += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i += 1
      continue
    }
    field += c
    i += 1
  }
  // flush trailing field/row if any content
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

// Returns an array of users reconstructed from CSV text.
export function parseCsv(text) {
  const rows = parseRows(text).filter((r) => r.some((c) => c.trim() !== ''))
  if (rows.length === 0) return []

  // skip header if present
  let start = 0
  const first = rows[0].map((c) => c.trim().toLowerCase())
  if (first[0] === 'name' && first.includes('throwtypename')) start = 1

  const byName = new Map()
  const order = []

  for (let r = start; r < rows.length; r++) {
    const [
      name,
      registrationDate,
      recordDate,
      throwTypeName,
      distance,
      score,
      isSuccessful,
      notes,
      matchId,
      matchDate,
      gameNumber,
      distanceSource,
      aimPins,
      aimX,
      aimY,
      fallen,
      moves,
      fieldBefore,
      aimKind,
    ] = rows[r]
    const trimmedName = (name || '').trim()
    if (!trimmedName) continue

    if (!byName.has(trimmedName)) {
      byName.set(trimmedName, {
        id: uuid(),
        name: trimmedName,
        registrationDate: registrationDate || new Date().toISOString(),
        throwRecords: [],
      })
      order.push(trimmedName)
    }
    const user = byName.get(trimmedName)

    // user-only row → no throw record
    if (!recordDate || recordDate.trim() === '') continue

    const record = {
      id: uuid(),
      date: recordDate,
      throwTypeName: throwTypeName || '',
      distance: distance === '' || distance == null ? 0 : Number(distance),
      score: score === '' || score == null ? 0 : Number(score),
      isSuccessful: String(isSuccessful).toLowerCase() !== 'false',
      notes: notes && notes.length ? notes : null,
      matchId: matchId ? matchId : null,
      matchDate: matchDate ? matchDate : null,
      gameNumber: gameNumber ? Number(gameNumber) : null,
    }
    if (distanceSource) record.distanceSource = distanceSource
    const aimList = pinList(aimPins)
    if (aimList && aimX !== '' && aimX != null) {
      record.aim = { pins: aimList, x: Number(aimX), y: Number(aimY) }
    }
    const fallenList = pinList(fallen)
    if (fallenList) record.fallen = fallenList
    // a coordinate record with nothing fallen is a miss (0点): keep it as an empty list
    else if (record.distanceSource === 'coord') record.fallen = []
    const moveList = decodeMoves(moves)
    if (moveList) record.moves = moveList
    const before = decodeField(fieldBefore)
    if (before) record.fieldBefore = before
    if (aimKind) record.aimKind = aimKind.trim()
    // older files: 飛ばし → 低弾道飛ばし, success by the current rule (so merges match)
    normalizeRecord(record)
    user.throwRecords.push(record)
  }

  return order.map((nm) => byName.get(nm))
}

// Content-based identity for a throw record (ids are not stable across a
// CSV export/import round-trip, so we dedupe by the meaningful fields).
export function recordKey(r) {
  return [r.date, r.throwTypeName, r.distance, r.score, r.isSuccessful, r.notes ?? ''].join('|')
}

/**
 * Merge imported users into existing users (non-destructive):
 *   - users matched by name; new users are appended
 *   - throw records deduped by recordKey, only new ones added
 *   - existing users absent from the import are kept untouched
 * Returns { users, stats:{ usersAdded, usersMerged, recordsAdded } } (pure).
 */
export function mergeUsers(existingUsers, importedUsers) {
  const users = deepClone(existingUsers)
  const byName = new Map(users.map((u) => [u.name, u]))
  let usersAdded = 0
  let usersMerged = 0
  let recordsAdded = 0

  for (const iu of importedUsers) {
    const existing = byName.get(iu.name)
    if (!existing) {
      const clone = deepClone(iu)
      users.push(clone)
      byName.set(clone.name, clone)
      usersAdded += 1
      recordsAdded += clone.throwRecords.length
    } else {
      usersMerged += 1
      const keys = new Set(existing.throwRecords.map(recordKey))
      for (const r of iu.throwRecords) {
        const k = recordKey(r)
        if (!keys.has(k)) {
          existing.throwRecords.push(deepClone(r))
          keys.add(k)
          recordsAdded += 1
        }
      }
    }
  }

  return { users, stats: { usersAdded, usersMerged, recordsAdded } }
}
