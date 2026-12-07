// Global constants and selectors for Cangjie Learner (ES module)

// Class names used across views
export const CLASSES = {
  press: "press",
  hint: "hint",
  disabled: "disabled",
  right: "right",
  wrong: "wrong",
  cursor: "cursor",
  radicalWrong: "radical-wrong",
  ready: "ready",
  fixedCodeSlots: "fixed-code-slots",
  hidden: "hidden",
  noFocus: "no-focus",
  current: "current",
  inlineSvg: "inline-svg",
  similarForm: "similar-form",
  similarFormTarget: "similar-form-target",
  similarFormsTitle: "similar-forms-title",
  similarFormShape: "similar-form-shape",
  similarFormRole: "similar-form-role",
  similarFormNote: "similar-form-note",
  statsCard: "stats-card",
  statsCardLabel: "stats-card-label",
  statsCardValue: "stats-card-value",
  statsCardNote: "stats-card-note",
  statsNone: "stats-none",
  matrixCorner: "matrix-corner",
  matrixCorrect: "matrix-correct",
  matrixWrong: "matrix-wrong",
  matrixCellButton: "matrix-cell-button",
  entryShape: "entry-shape",
  entryGlyph: "entry-glyph",
  resizeHandle: "resize-handle",
  resizing: "resizing",
  selected: "selected",
  paused: "paused",
  auxReviewShapes: "aux-review-shapes",
  auxReviewExamples: "aux-review-examples",
  auxReviewNote: "aux-review-note",
  auxReviewEmpty: "aux-review-empty",
  auxReviewGlyphs: "aux-review-glyphs",
  visuallyHidden: "visually-hidden",
  shuoMingNotes: "shuo-ming-notes",
  questGlyph: "quest-glyph",
};

// Custom properties set from JS
export const CSS_VARS = {
  glyphOffset: "--glyph-offset",
};

// DOM selectors used by views/controllers
export const SELECTORS = {
  keyboardMap: "#keyboardMap",
  questAlphabet: "#questAlphabet",
  auxPanel: "#auxPanel",
  auxSimilarForms: ".similar-forms",
  inputBar: "#inputBar",
  backspaceKey: "#backspaceKey",
  // The 字code list in keyExercise.html, which the app does not read for now
  characterList: "#character",
  modeSelect: "#modeSelect",
  categorySelect: "#categorySelect",
  toggleLayout: "#toggleLayout",
  toggleVisibilityBtn: "#toggleVisibilityBtn",
  toggleCodeBtn: "#toggleCodeBtn",
  openStatsBtn: "#openStatsBtn",
  statsDialog: "#statsDialog",
  statsSummary: ".stats-summary",
  statsTopConfusions: ".stats-top-confusions",
  statsMatrix: ".confusion-matrix",
  statsEmpty: ".stats-empty",
  statsClearBtn: ".stats-clear",
  confusionEntries: ".confusion-entries",
  confusionEntriesTitle: "#confusionEntriesTitle",
  toggleReviewBtn: "#toggleReviewBtn",
  auxReview: "#auxReview",
  auxReviewTitle: "#auxReviewTitle",
  auxReviewBody: ".aux-review-body",
};

// UI text for 查字形: the 輔助字形 table of one 倉頡字母
export const AUX_REVIEW_TEXT = {
  open: "查字形",
  close: "返回練習",
  title: (radicalChar, letter) =>
    `${radicalChar} ${letter.toUpperCase()} 的輔助字形`,
  columns: ["輔助字形", "字例", "說明"],
  noForms: (radicalChar) => `「${radicalChar}」沒有輔助字形。`,
  loading: "載入中…",
  loadFailed: "無法載入輔助字形資料。",
  pausedTitle: "查字形中，練習暫停",
};

// UI text for the stats dialog
export const STATS_TEXT = {
  modeNames: { radical: "字根", aux: "輔助字形", char: "單字" },
  // Note under each accuracy card: how many quests the percentage covers
  attemptCount: (mode, count) =>
    ({
      char: `${count} 字`,
      radical: `${count} 個字根`,
      aux: `${count} 個字形`,
    })[mode] ?? `${count} 題`,
  confusionLine: (expected, typed, count) =>
    `${expected} 按成 ${typed}：${count} 次`,
  noConfusions: "還沒有按錯的紀錄",
  noMatrixData: "練習後，這裡會顯示混淆矩陣",
  matrixCorner: "正確＼按下",
  entriesTitle: (expected, typed, count) =>
    `${expected} 按成 ${typed}：${count} 次，由新到舊`,
  clearConfirm: "確定要清除所有練習紀錄嗎？",
};

// On-screen keyboard size, as a multiplier of its default size
export const KEYBOARD_SCALE = {
  default: 1,
  min: 0.5,
  max: 3,
};

// UI text for the 隱藏字碼 toggle (單字 mode only)
export const CODE_TOGGLE_TEXT = {
  hide: "隱藏字碼",
  show: "顯示字碼",
  disabledTitle: "只有單字模式會顯示字碼",
};

// Cangjie codes are at most 5 keys: one quest bar slot each
export const MAX_CODE_LENGTH = 5;

// Value passed to the on-screen key tap handler for the backspace key
export const BACKSPACE_KEY = "backspace";

// Valid key regex (only a..z, checked after lowercasing)
export const INVALID_KEY_REGEX = /[^a-z]/;

// Timings (ms)
export const TIMINGS = {
  pressMs: 150,
  overlayDelayMs: 200,
  // 單字: how long the finished, fully coloured glyph stays before the next quest
  charCompletePauseMs: 500,
};

// Local storage keys / prefixes
export const STORAGE_KEYS = {
  totalWeightSuffix: "totalWeight",
  characterListSuffix: "characters",
  keystrokeLog: "keystrokeLog",
  keyboardScale: "keyboardScale",
  isCodeHidden: "isCodeHidden",
};

// Aux data locations
export const AUX_BASE_PATH = "experiment/輔助字形/";
export const AUX_JSON_PATH = "experiment/auxiliary_forms.json";
// Built by experiment/bundle_auxiliary_svgs.py during deploy
export const AUX_SVG_BUNDLE_PATH = "experiment/auxiliary_svgs.json";
// 相近字形辨析 exported from zh.wikibooks 倉頡輸入法/輔助字形
export const SIMILAR_FORMS_JSON_PATH = "experiment/similar_forms.json";
// 相近字形辨析 written for this app, not taken from the wikibook (every group
// in it is marked "source": "own"); see ONBOARDING.md
export const OWN_SIMILAR_FORMS_JSON_PATH = "experiment/similar_forms_own.json";
// For each 字例, the 輔助字形 each code key uses; made in experiment/component-labeler
export const AUX_FORM_SLOTS_JSON_PATH = "experiment/aux_form_slots.json";
// For each 字例, which code key each component of its SVG belongs to; made in
// experiment/component-labeler
export const COMPONENT_LABELS_JSON_PATH = "experiment/component_labels.json";

// 單字 quest glyph: a component takes its key's colour once typed right. No
// red among the key colours, since red marks the component of a wrong key
export const QUEST_GLYPH_COLORS = {
  keys: ["#3e63dd", "#30a46c", "#8e4ec6", "#f76b15", "#12a594"],
  pending: "#cfcfcf",
  wrong: "#e5484d",
};

// UI text for 相近字形辨析 (shown when a similar-looking form's key is pressed)
export const SIMILAR_FORMS_TEXT = {
  title: "相近字形辨析",
  targetRole: "正確答案",
  confusedRole: "易混淆",
};

// Footnotes (<ref>) of a 說明, shown folded under it
export const SHUO_MING_TEXT = {
  notesSummary: "註解",
  sourceLink: "來源",
};

// Radical pools (kept identical to original logic)
export const RADICAL_POOLS = {
  philosophy: ["日a", "月b", "金c", "木d", "水e", "火f", "土g"],
  stroke: ["竹h", "戈i", "十j", "大k", "中l", "一m", "弓n"],
  human: ["人o", "心p", "手q", "口r"],
  shape: ["尸s", "廿t", "山u", "女v", "田w", "卜y"],
};
RADICAL_POOLS.all = [
  ...RADICAL_POOLS.philosophy,
  ...RADICAL_POOLS.stroke,
  ...RADICAL_POOLS.human,
  ...RADICAL_POOLS.shape,
  "難x",
];
