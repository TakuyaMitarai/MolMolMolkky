// Pinia store — the Vue equivalent of DataManager (ObservableObject).
// Holds users / currentGame / gameHistory / throwTypes, autosaves to
// localStorage, and provides CSV import/export.

import { defineStore } from 'pinia'
import { markRaw } from 'vue'
import { buildModels, learnRecord, modelsToCsv, parseModelsCsv } from '../lib/learning.js'
import { learningPlayers, buildAverageSkill, buildSkill, reachOf } from '../lib/skill.js'
import { createUser, createGameRecord, defaultThrowTypes, createThrowType } from '../lib/models.js'
import { migrateAll, ensureThrowTypes, SCHEMA } from '../lib/migrate.js'
import { coordSuccess } from '../lib/field.js'
import { getRecommendations } from '../lib/recommendations.js'
import { resetWithSameTeams } from '../lib/gameEngine.js'
import { serializeCsv, parseCsv, mergeUsers } from '../lib/csv.js'
import { loadState, saveState, clearState, loadModelBase, saveModelBase } from '../lib/persistence.js'

export const useDataStore = defineStore('data', {
  state: () => ({
    users: [],
    currentGame: null,
    gameHistory: [],
    throwTypes: defaultThrowTypes(),
    loaded: false,
    // UI preference for the game screen's "投擲詳細" switch. Session-only:
    // deliberately not written to localStorage.
    recordDetails: true,
    // Home-screen switch for the demo (manual mapping + recommendations).
    // Off = the app behaves exactly as before. Saved with the rest of the state.
    demoMode: false,
    // Learned models (lib/learning.js): rebuilt from the records when first
    // needed, then taught each new throw. Not saved — they come back from the
    // records. `modelBase` is a set read from a models CSV to start from.
    learned: null,
    learnedVersion: 0,
    modelBase: null,
  }),

  actions: {
    // ----- persistence -----
    loadFromStorage() {
      if (this.loaded) return
      const saved = loadState()
      if (saved) {
        this.users = saved.users ?? []
        this.currentGame = saved.currentGame ?? null
        this.gameHistory = saved.gameHistory ?? []
        this.throwTypes =
          saved.throwTypes && saved.throwTypes.length ? saved.throwTypes : defaultThrowTypes()
        this.demoMode = !!saved.demoMode
        const baseCsv = loadModelBase()
        this.modelBase = baseCsv ? markRaw(parseModelsCsv(baseCsv)) : null
        // older data (once): 飛ばし → 低弾道飛ばし, coordinate records re-checked
        // for success; always: the field before a throw copied onto its record
        const from = saved.schema ?? 1
        const changed = migrateAll(this, from)
        if (this.ensureDefaults(from) || changed || from < SCHEMA) this.persist()
      }
      this.loaded = true
    },
    persist() {
      saveState({
        users: this.users,
        currentGame: this.currentGame,
        gameHistory: this.gameHistory,
        throwTypes: this.throwTypes,
        demoMode: this.demoMode,
        schema: SCHEMA,
      })
    },
    // ----- learned models -----
    ensureModels() {
      if (!this.learned) this.rebuildModels()
      return this.learned
    },
    // replay every record (after the imported base, if any)
    rebuildModels() {
      this.learned = markRaw(buildModels(learningPlayers(this.users), this.modelBase))
      this.learnedVersion += 1
    },
    // records changed in a way one more step cannot follow (undo, edit, import)
    invalidateModels() {
      if (this.learned) this.rebuildModels()
    },
    // a new throw: one more step for the models it touches
    teachModels(user, record) {
      if (!this.learned) return
      const sk = buildSkill(user.throwRecords, buildAverageSkill(this.users))
      if (learnRecord(this.learned, user.name, record, reachOf(sk))) {
        this.learned.records += 1
        this.learnedVersion += 1
      }
    },
    exportModelsCsv() {
      return modelsToCsv(this.ensureModels())
    },
    // returns false when the file holds no models
    importModelsCsv(text) {
      const base = parseModelsCsv(text)
      if (!base) return false
      this.modelBase = markRaw(base)
      saveModelBase(text)
      this.rebuildModels()
      return true
    },
    clearModelBase() {
      this.modelBase = null
      saveModelBase(null)
      this.invalidateModels()
    },

    setDemoMode(on) {
      this.demoMode = !!on
      this.persist()
    },
    clearAll() {
      this.users = []
      this.currentGame = null
      this.gameHistory = []
      this.throwTypes = defaultThrowTypes()
      clearState()
      this.invalidateModels()
    },

    // ----- users -----
    addUser(name) {
      this.users.push(createUser(name))
      this.persist()
    },
    updateUser(user) {
      const i = this.users.findIndex((u) => u.id === user.id)
      if (i >= 0) {
        this.users[i] = user
        this.persist()
      }
    },
    deleteUser(user) {
      this.users = this.users.filter((u) => u.id !== user.id)
      this.persist()
      this.invalidateModels()
    },
    userByName(name) {
      return this.users.find((u) => u.name === name)
    },

    // ----- throw records -----
    addThrowRecord(user, record) {
      const i = this.users.findIndex((u) => u.id === user.id)
      if (i >= 0) {
        this.users[i].throwRecords.push(record)
        this.persist()
        this.teachModels(this.users[i], record)
      }
    },
    // Remove a stats record by its id (used when an undo reverts a throw).
    removeThrowRecordById(userId, recordId) {
      const i = this.users.findIndex((u) => u.id === userId)
      if (i < 0) return
      this.users[i].throwRecords = this.users[i].throwRecords.filter((r) => r.id !== recordId)
      this.persist()
      this.invalidateModels()
    },
    // Overwrite a stats record's score (and details when provided). Used when a
    // turn is edited and when an edit is undone (reconcileStats 'update' op).
    applyRecordUpdate(userId, recordId, score, details) {
      const i = this.users.findIndex((u) => u.id === userId)
      if (i < 0) return
      const rec = this.users[i].throwRecords.find((r) => r.id === recordId)
      if (!rec) return
      rec.score = score
      if (details) {
        rec.throwTypeName = details.throwTypeName
        // a distance measured from coordinates stays as measured
        if (rec.distanceSource !== 'coord') rec.distance = details.distance
        rec.isSuccessful = details.isSuccessful
        if (details.notes !== undefined) rec.notes = details.notes
      } else {
        rec.isSuccessful = score !== 0
      }
      // with coordinates, success follows the rule: only the aimed pin fell
      if (rec.distanceSource === 'coord' && Array.isArray(rec.fallen)) {
        rec.isSuccessful = coordSuccess({
          aimPins: rec.aim?.pins ?? [],
          fallen: score === 0 ? [] : rec.fallen,
          score,
          throwTypeName: rec.throwTypeName,
          aimKind: rec.aimKind,
        })
        if (details) details.isSuccessful = rec.isSuccessful
      }
      this.persist()
      this.invalidateModels()
    },

    // ----- game -----
    startNewGame(teams) {
      this.currentGame = createGameRecord(teams)
      this.persist()
    },
    updateCurrentGame(game) {
      this.currentGame = game
      this.persist()
    },
    finishGame() {
      if (this.currentGame) {
        this.gameHistory.push(this.currentGame)
        this.currentGame = null
        this.persist()
      }
    },
    // "同じチームで得点をリセット": archive the finished match exactly like
    // finishGame does, then start a fresh one with the same teams (in the
    // given throwing order) and every score back at zero.
    restartWithSameTeams(orderedTeams) {
      if (!this.currentGame) return
      const finished = this.currentGame
      this.gameHistory.push(finished)
      this.currentGame = resetWithSameTeams(finished, orderedTeams)
      this.persist()
    },
    clearCurrentGame() {
      this.currentGame = null
      this.persist()
    },

    // ----- recommendations -----
    getRecommendations(currentScore, maxMoves = 3) {
      return getRecommendations(currentScore, maxMoves)
    },

    // ----- throw types -----
    addThrowType(name) {
      this.throwTypes.push(createThrowType(name, { isDefault: false, isDeletable: true }))
      this.persist()
    },
    deleteThrowType(throwType) {
      if (throwType.isDeletable) {
        this.throwTypes = this.throwTypes.filter((t) => t.id !== throwType.id)
        this.persist()
      }
    },
    reorderThrowTypes(newList) {
      this.throwTypes = newList
      this.persist()
    },
    // Ensure default throw types exist for users with older saved data
    // (飛ばし becomes 低弾道飛ばし, 高弾道飛ばし is added). Returns true on change.
    ensureDefaults(fromSchema = SCHEMA) {
      const { list, changed } = ensureThrowTypes(this.throwTypes, { renameLegacy: fromSchema < 2 })
      if (changed) this.throwTypes = list
      return changed
    },

    // ----- CSV import / export -----
    exportCsv() {
      return serializeCsv(this.users)
    },
    // Merge imported CSV into existing data (non-destructive). Returns stats.
    importCsv(text) {
      const imported = parseCsv(text)
      const { users, stats } = mergeUsers(this.users, imported)
      this.users = users
      this.persist()
      this.invalidateModels()
      return stats
    },
    // Replace all users with the CSV contents (kept for an explicit overwrite).
    replaceFromCsv(text) {
      this.users = parseCsv(text)
      this.persist()
      this.invalidateModels()
      return this.users.length
    },
  },
})
