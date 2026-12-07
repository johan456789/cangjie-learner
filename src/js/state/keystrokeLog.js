// Keystroke log with localStorage backing and in-memory fallback.
// Feeds the confusion matrix (字根 and 輔助字形 modes) and, later, analysis of
// which 單字 decompositions are weakest.

import { STORAGE_KEYS } from "../constants.js";

export const MAX_LOG_ENTRIES = 10000;
// 單字 counts too: each of its keys is paired with the 輔助字形 it stands for
export const CONFUSION_MATRIX_MODES = ["radical", "aux", "char"];
export const CANGJIE_KEYS = [..."abcdefghijklmnopqrstuvwxy"];

const LOG_KEY = STORAGE_KEYS.keystrokeLog;

let entries = null;

function getStorage() {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

function loadEntries() {
  if (entries) return entries;
  entries = [];
  try {
    const parsed = JSON.parse(getStorage()?.getItem(LOG_KEY) ?? "[]");
    if (Array.isArray(parsed)) entries = parsed;
  } catch {}
  return entries;
}

function persistEntries() {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(LOG_KEY, JSON.stringify(entries));
  } catch {
    // Over quota: drop the oldest half and retry once
    entries.splice(0, Math.ceil(entries.length / 2));
    try {
      storage.setItem(LOG_KEY, JSON.stringify(entries));
    } catch {}
  }
}

/**
 * Append one keystroke. Keeps the newest MAX_LOG_ENTRIES entries.
 * @param {{mode:string, category:string|null, quest:string, code:string,
 *   position:number, expected:string, typed:string, isCorrect:boolean}} keystroke
 *   plus optional mode-specific fields (e.g. radical, auxForm in aux mode)
 * @returns {Object|null} the stored entry
 */
export function recordKeystroke(keystroke) {
  if (!keystroke || !keystroke.mode || !keystroke.expected || !keystroke.typed)
    return null;
  const log = loadEntries();
  const entry = { timestamp: Date.now(), ...keystroke };
  log.push(entry);
  if (log.length > MAX_LOG_ENTRIES) log.splice(0, log.length - MAX_LOG_ENTRIES);
  persistEntries();
  return entry;
}

/** @returns {Object[]} a copy of the log, oldest first */
export function getKeystrokeLog() {
  return loadEntries().slice();
}

export function clearKeystrokeLog() {
  entries = [];
  persistEntries();
}

/**
 * Count expected vs typed keys: counts[expected][typed].
 * The diagonal holds correct keystrokes, everything else is a confusion.
 * @param {Object[]} [log]
 * @param {{modes?: string[]}} [options]
 * @returns {Object<string, Object<string, number>>}
 */
export function buildConfusionMatrix(
  log = getKeystrokeLog(),
  { modes = CONFUSION_MATRIX_MODES } = {},
) {
  const counts = {};
  for (const expected of CANGJIE_KEYS) {
    counts[expected] = {};
    for (const typed of CANGJIE_KEYS) counts[expected][typed] = 0;
  }
  for (const entry of log) {
    if (!entry || !modes.includes(entry.mode)) continue;
    const row = counts[entry.expected];
    if (!row || !(entry.typed in row)) continue;
    row[entry.typed] += 1;
  }
  return counts;
}

/**
 * Keystrokes behind one confusion matrix cell, newest first.
 * @param {Object[]} log
 * @param {string} expected
 * @param {string} typed
 * @param {{modes?: string[]}} [options]
 * @returns {Object[]}
 */
export function findConfusionEntries(
  log,
  expected,
  typed,
  { modes = CONFUSION_MATRIX_MODES } = {},
) {
  return log
    .filter(
      (entry) =>
        entry &&
        modes.includes(entry.mode) &&
        entry.expected === expected &&
        entry.typed === typed,
    )
    .reverse();
}

let lastAttemptId = 0;

/**
 * ID for a quest that just appeared: its time in ms, bumped past the
 * previous ID so two quests in the same millisecond stay distinct.
 * @returns {number}
 */
export function createAttemptId() {
  lastAttemptId = Math.max(Date.now(), lastAttemptId + 1);
  return lastAttemptId;
}

// The key that completes a quest: correct, and the last key of its code.
// Keys are only logged while every earlier key is right, so this is exact.
function isCompletingKeystroke(entry) {
  return (
    entry.isCorrect &&
    typeof entry.code === "string" &&
    entry.position === entry.code.length - 1
  );
}

/**
 * Split the log into attempts, one per quest shown.
 * Entries with an attemptId group by it. Older entries without one start a
 * new attempt after a completing key or when the mode or quest changes, so
 * a quest abandoned and then shown again right away merges into the next.
 * @param {Object[]} [log]
 * @returns {{mode:string, quest:string, keystrokes:Object[],
 *   isCompleted:boolean, hasMistake:boolean}[]}
 */
export function groupAttempts(log = getKeystrokeLog()) {
  const attempts = [];
  let current = null;
  for (const entry of log) {
    if (!entry || !entry.mode) continue;
    const isNewAttempt =
      !current ||
      current.attemptId !== entry.attemptId ||
      (entry.attemptId == null &&
        (current.isCompleted ||
          current.mode !== entry.mode ||
          current.quest !== entry.quest));
    if (isNewAttempt) {
      current = {
        attemptId: entry.attemptId,
        mode: entry.mode,
        quest: entry.quest,
        keystrokes: [],
        isCompleted: false,
        hasMistake: false,
      };
      attempts.push(current);
    }
    current.keystrokes.push(entry);
    if (!entry.isCorrect) current.hasMistake = true;
    if (isCompletingKeystroke(entry)) current.isCompleted = true;
  }
  return attempts.map(({ attemptId, ...attempt }) => attempt);
}

/**
 * First-try accuracy per mode, counted in attempts (quests shown).
 * An attempt with a wrong key is wrong even if abandoned; one finished
 * without a wrong key is correct; one abandoned with no wrong key has no
 * verdict and is left out.
 * @param {Object[]} [log]
 * @returns {Object<string, {attempts:number, correct:number}>}
 */
export function summarizeAccuracy(log = getKeystrokeLog()) {
  const summary = {};
  for (const attempt of groupAttempts(log)) {
    if (!attempt.hasMistake && !attempt.isCompleted) continue;
    summary[attempt.mode] ??= { attempts: 0, correct: 0 };
    summary[attempt.mode].attempts += 1;
    if (!attempt.hasMistake) summary[attempt.mode].correct += 1;
  }
  return summary;
}

/**
 * Most frequent wrong keys, most common first.
 * share is the fraction of all presses for that expected key.
 * @param {Object<string, Object<string, number>>} matrix from buildConfusionMatrix
 * @param {number} [limit]
 * @returns {{expected:string, typed:string, count:number, share:number}[]}
 */
export function findTopConfusions(matrix, limit = 10) {
  const confusions = [];
  for (const [expected, row] of Object.entries(matrix)) {
    const rowTotal = Object.values(row).reduce((sum, n) => sum + n, 0);
    for (const [typed, count] of Object.entries(row)) {
      if (typed === expected || count === 0) continue;
      confusions.push({ expected, typed, count, share: count / rowTotal });
    }
  }
  confusions.sort((a, b) => b.count - a.count || b.share - a.share);
  return confusions.slice(0, limit);
}
