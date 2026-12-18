// Domain model factory functions — plain JS objects mirroring the Swift structs.
// IDs use crypto.randomUUID(). Dates are ISO 8601 strings (JSON/CSV friendly).

import { GASHA, LOW_FLY, HIGH_FLY } from './throwTypes.js'

export function uuid() {
  return crypto.randomUUID()
}

export function nowIso() {
  return new Date().toISOString()
}

// ----- User & throw records -----
export function createUser(name) {
  return {
    id: uuid(),
    name,
    registrationDate: nowIso(),
    throwRecords: [],
  }
}

export function createThrowRecord({
  throwTypeName,
  distance,
  score,
  isSuccessful = true,
  notes = null,
  date = nowIso(),
  id = uuid(),
  // Which game the throw belongs to (null for practice records):
  // matchId = GameRecord.id, matchDate = GameRecord.date, gameNumber = 第N ゲーム.
  matchId = null,
  matchDate = null,
  gameNumber = null,
  // Coordinates (demo / map version only). Ground coordinates in metres with the
  // throwing position at (0, 0). Records without them are the older manual
  // ones: their `distance` is the value picked by hand.
  //   distanceSource: 'coord' (distance = |aim| from (0, 0)) or 'manual'
  //   aim:    { pins:[n…], x, y } — the target before the throw
  //   fallen: [n…] — pins that fell
  //   moves:  [{ n, kind:'fallen'|'pushed', from:{x,y}, to:{x,y}, distance, along, lateral }]
  distanceSource = null,
  aim = null,
  fallen = null,
  moves = null,
  //   fieldBefore: [{ n, x, y }×12] — every pin before the throw, so each
  //   pin's position relative to the aim can be worked out later
  fieldBefore = null,
  //   aimKind: 'single' (一品狙い) | 'multi' (複数ピン, no aim) | 'break' (ガシャ)
  aimKind = null,
}) {
  const record = { id, date, throwTypeName, distance, score, isSuccessful, notes, matchId, matchDate, gameNumber }
  if (distanceSource) record.distanceSource = distanceSource
  if (aimKind) record.aimKind = aimKind
  if (aim) record.aim = aim
  if (fallen) record.fallen = fallen
  if (moves) record.moves = moves
  if (fieldBefore) record.fieldBefore = fieldBefore
  return record
}

// ----- Throw types -----
export function createThrowType(name, { isDefault = false, isDeletable = true } = {}) {
  return { id: uuid(), name, isDefault, isDeletable }
}

export function defaultThrowTypes() {
  return [
    createThrowType('横投げ', { isDefault: true, isDeletable: true }),
    createThrowType('縦投げ', { isDefault: true, isDeletable: true }),
    createThrowType(LOW_FLY, { isDefault: true, isDeletable: true }),
    createThrowType(HIGH_FLY, { isDefault: true, isDeletable: true }),
    createThrowType('バック', { isDefault: true, isDeletable: true }),
    createThrowType(GASHA, { isDefault: true, isDeletable: false }),
    createThrowType('ふわ投げ', { isDefault: true, isDeletable: true }),
  ]
}

// ----- Game / team / player -----
export function createPlayer(name, { isRegistered = false, user = null } = {}) {
  return { id: uuid(), name, isRegistered, user }
}

export function createTeam(name, players) {
  return {
    id: uuid(),
    name,
    players,
    currentGameScore: 0,
    turnHistory: [],
    missCount: 0,
    currentPlayerIndex: 0,
    gameResults: [], // { gameNumber, finalScore, isWinner, completedAt }
    cumulativeScore: 0,
    isEliminated: false,
    selectedSkittles: [], // Set serialized as array
  }
}

export function createTurnRecord({ playerName, playerIndex, score, isMiss = false, seq = 0 }) {
  return {
    id: uuid(),
    playerName,
    playerIndex,
    score,
    timestamp: nowIso(),
    isMiss,
    seq, // monotonic play-order index within the game (set by recordScore)
    throwRecordId: null, // links to a User.throwRecords entry (stats) when one was saved
    details: null, // { throwTypeName, distance, isSuccessful, notes } when detail was saved
    // Demo (map) only: where the 12 pins stood before this throw, so undo can
    // put them back. GameRecord.field holds the positions after the latest throw.
    fieldBefore: null,
  }
}

export function createGameRecord(teams) {
  return {
    id: uuid(),
    date: nowIso(),
    teams,
    currentTeamIndex: 0,
    currentPlayerIndex: 0,
    gameNumber: 1,
    isFinished: false,
    winner: null,
  }
}

export function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj))
}
