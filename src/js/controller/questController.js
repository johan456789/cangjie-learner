// Controller wiring state and views as ES module
import {
  CLASSES,
  SELECTORS,
  INVALID_KEY_REGEX,
  TIMINGS,
  RADICAL_POOLS,
  AUX_JSON_PATH,
  AUX_SVG_BUNDLE_PATH,
  SIMILAR_FORMS_JSON_PATH,
  OWN_SIMILAR_FORMS_JSON_PATH,
  AUX_FORM_SLOTS_JSON_PATH,
  COMPONENT_LABELS_JSON_PATH,
  QUEST_GLYPH_COLORS,
  STATS_TEXT,
  STORAGE_KEYS,
  CODE_TOGGLE_TEXT,
  MAX_CODE_LENGTH,
  BACKSPACE_KEY,
  AUX_REVIEW_TEXT,
} from "../constants.js";
import {
  findSimilarFormsComparison,
  mergeSimilarFormGroups,
} from "../state/similarForms.js";
import {
  initializeState,
  pickRandomCharacter,
  compareInput,
  computeIndicators,
  maskIndicatorsForHiddenCode,
  setMode as setModeState,
} from "../state/questState.js";
import {
  renderKeyboardLabels,
  applyKeyStates,
  getOriginalLabels,
  bindKeyHoldHandlers,
  bindKeyTapHandler,
  applySelectedKey,
} from "../view/keyboardView.js";
import {
  setAuxReviewOpen,
  renderAuxReview,
  renderAuxReviewMessage,
} from "../view/auxReviewView.js";
import {
  renderQuestCharacter,
  applyQuestIndicators,
  applyQuestGlyphColors,
  setCodeHidden,
} from "../view/questBarView.js";
import { parseGlyph } from "../view/glyphGeometry.js";
import {
  renderAuxPanel,
  applyAuxDetails,
  setAuxPanelVisible,
} from "../view/auxiliaryView.js";
import { setAuxSvgBundle, auxSvgText } from "../view/auxSvgSource.js";
import { buildCharQuests, colorOfGlyphSlot } from "../state/charQuests.js";
import {
  buildFormPlaces,
  findCharMistakeHint,
  isCharMistakeHintShown,
} from "../state/charMistakeHint.js";
import {
  registerCharacters as registerQuestCharacters,
  adjustByOutcome,
  weightedPickAvoidRepeat,
  pickWeightedCharacter,
} from "../state/questWeights.js";
import {
  recordKeystroke,
  clearKeystrokeLog,
  createAttemptId,
} from "../state/keystrokeLog.js";
import { renderStats } from "../view/statsView.js";
import { bindKeyboardResize } from "../view/keyboardResize.js";

const constants = {
  CLASSES: CLASSES,
  SELECTORS: SELECTORS,
  INVALID_KEY_REGEX: INVALID_KEY_REGEX,
  TIMINGS: TIMINGS,
  RADICAL_POOLS: RADICAL_POOLS,
};

const stateApi = {
  initializeState: initializeState,
  pickRandomCharacter: pickRandomCharacter,
  compareInput: compareInput,
  computeIndicators: computeIndicators,
  setMode: setModeState,
};

const keyboardView = {
  renderKeyboardLabels: renderKeyboardLabels,
  applyKeyStates: applyKeyStates,
  getOriginalLabels: getOriginalLabels,
  bindKeyHoldHandlers: bindKeyHoldHandlers,
};

const questBarView = {
  renderQuestCharacter: (args) =>
    renderQuestCharacter({ ...args, isCodeHidden: app.isCodeHidden }),
  applyQuestIndicators: applyQuestIndicators,
  setCodeHidden: setCodeHidden,
};

function readIsCodeHidden() {
  try {
    return window.localStorage.getItem(STORAGE_KEYS.isCodeHidden) === "true";
  } catch (e) {
    return false;
  }
}

function writeIsCodeHidden(isCodeHidden) {
  try {
    window.localStorage.setItem(
      STORAGE_KEYS.isCodeHidden,
      String(isCodeHidden)
    );
  } catch (e) {}
}

const app = {
  state: null,
  // Changes whenever a new quest is shown; groups its keystrokes
  attemptId: null,
  originalLabels: null,
  isEnglishLayout: false,
  // 隱藏字碼: in 單字 mode, mask the code and the keyboard hint
  isCodeHidden: false,
  aux: {
    data: null, // loaded JSON
    letterToRows: null,
    current: null, // selection detail
    similarFormGroups: [], // 相近字形辨析 groups (loaded JSON)
    formPlaces: {}, // 輔助字形 file → its table row, for the 單字 mistake hint
  },
  // 單字: the 字例 quests, loaded with the aux data
  char: {
    questById: new Map(),
    current: null, // the quest on screen
    glyphById: new Map(), // parsed 字例 SVGs
    pauseTimer: null, // set while the finished glyph is shown
  },
  // Track radical-mode round state for per-round weight adjustment
  radicalRound: null,
  // Input as of the previous check, to spot the key that was just typed
  lastInput: "",
  // 查字形: while open, keys pick which 倉頡字母's 輔助字形 to show
  review: {
    isOpen: false,
    selectedKey: "a",
  },
};

let debugEnabled = false;
const rafState = { scheduled: false, lastInput: "" };

function applyRoundAdjustment(params) {
  const mode = params && params.mode;
  const entityId = params && params.entityId;
  const completed = !!(params && params.completed);
  const input = (params && params.input) || "";
  const compareIndex = Number(params && params.compareIndex) || 0;
  const roundState = params && params.roundState;
  if (!mode || !entityId || !roundState) return;
  if (roundState.roundAdjusted) return;
  if (input && compareIndex < input.length) {
    adjustByOutcome(mode, entityId, "wrong");
    roundState.wrongCounted = true;
    roundState.roundAdjusted = true;
  } else if (completed && !roundState.wrongCounted) {
    adjustByOutcome(mode, entityId, "right");
    roundState.roundAdjusted = true;
  }
}

function findRadicalCharForLetter(letter) {
  const entry = constants.RADICAL_POOLS.all.find(
    (item) => item.charAt(item.length - 1) === letter
  );
  return entry ? entry.charAt(0) : "";
}

function describeCurrentQuest() {
  const mode = app.state.mode;
  const code = app.state.nowCharacter;
  if (mode === "char") {
    return { quest: app.char.current?.id || "", code: code };
  }
  if (mode === "aux") {
    const current = app.aux.current || {};
    return {
      quest: current.ziliFile || "",
      code: code,
      radical: current.radicalChar || "",
      auxForm: (current.fuzhuFiles || [])[current.fuzhuIndex] || "",
    };
  }
  return { quest: findRadicalCharForLetter(code), code: code };
}

// Log the key just typed, but only while every key before it is right:
// after a mistake the rest of the input no longer lines up with the code
function logTypedKey(previousInput, input, mismatchIndex) {
  const isSingleKeyAdded =
    input.length === previousInput.length + 1 &&
    input.startsWith(previousInput);
  if (!isSingleKeyAdded) return;
  const position = input.length - 1;
  if (mismatchIndex < position) return;
  const expected = app.state.nowCharacter.charAt(position);
  if (!expected) return;
  const typed = input.charAt(position);
  const mode = app.state.mode;
  const quest = describeCurrentQuest();
  // 單字: the 輔助字形 this key stands for in the character, as aux mode logs
  if (mode === "char") {
    const auxForm = app.char.current?.forms[position];
    if (auxForm) quest.auxForm = auxForm;
  }
  recordKeystroke({
    mode: mode,
    attemptId: app.attemptId,
    category: mode === "char" ? null : app.state.activeCategoryKey,
    ...quest,
    position: position,
    expected: expected,
    typed: typed,
    isCorrect: typed === expected,
  });
}

export function init() {
  app.isCodeHidden = readIsCodeHidden();
  // 單字 quests come with the aux data, loaded below
  app.state = stateApi.initializeState({
    defaultCharacterArray: [],
    radicalPools: constants.RADICAL_POOLS,
  });
  app.originalLabels = keyboardView.getOriginalLabels();

  // Ensure persistent pressed-state handlers are attached once
  if (keyboardView.bindKeyHoldHandlers) keyboardView.bindKeyHoldHandlers();

  // Prepare aux panel DOM early to avoid layout jank later
  try {
    renderAuxPanel();
    // Hidden by default; only visible in aux mode
    setAuxPanelVisible(false);
  } catch (e) {}

  updateIndicators("");
  // The quest bar stays blank until the first 單字 quest is loaded
  ensureAuxDataLoaded()
    .then(() => {
      if (app.state.mode === "char" && !app.char.current) selectAndRenderNextChar();
    })
    .catch(() => {});
}

function mapLabels(code, labels) {
  const result = [];
  for (let i = 0; i < code.length; i++) {
    const a = code.charAt(i) || " ";
    result.push(labels[a] || " ");
  }
  return result;
}

function updateIndicators(input) {
  rafState.lastInput = input;
  if (rafState.scheduled) return;
  rafState.scheduled = true;
  const raf =
    window.requestAnimationFrame ||
    function (cb) {
      return setTimeout(cb, 0);
    };
  raf(function () {
    rafState.scheduled = false;
    const t0 =
      debugEnabled && typeof performance !== "undefined"
        ? performance.now()
        : 0;
    let data = stateApi.computeIndicators(app.state, rafState.lastInput);
    // A hidden code must not leak through the hinted key or its length
    if (app.state.mode === "char" && app.isCodeHidden) {
      data = maskIndicatorsForHiddenCode(
        data,
        rafState.lastInput,
        MAX_CODE_LENGTH
      );
      data.typedLabels = mapLabels(
        rafState.lastInput.slice(0, MAX_CODE_LENGTH),
        app.originalLabels
      );
    }
    const t1 =
      debugEnabled && typeof performance !== "undefined"
        ? performance.now()
        : 0;
    questBarView.applyQuestIndicators(data);
    if (app.state.mode === "char") {
      applyCharGlyphColors(rafState.lastInput);
      applyCharMistakeHint(rafState.lastInput);
    }
    if (app.state.mode === "aux") {
      const current = app.aux.current;
      if (current) {
        applyAuxDetails({
          show: !!data.radicalWrong,
          fuzhuFiles: current.fuzhuFiles || [],
          currentFuzhuIndex: current.fuzhuIndex,
          shuoMingHtml: current.shuoMingHtml || "",
          similarForms: data.radicalWrong
            ? buildSimilarFormRows(
                (current.fuzhuFiles || [])[current.fuzhuIndex],
                rafState.lastInput.charAt(0)
              )
            : [],
        });
      }
    }
    // While reviewing every key is selectable, and hints would give answers away
    keyboardView.applyKeyStates(
      app.review.isOpen
        ? {}
        : {
            hintKey: data.hintKey,
            disabledKeys: computeDisabledKeys(app.state),
          }
    );
    if (debugEnabled && typeof performance !== "undefined") {
      const t2 = performance.now();
      try {
        console.log(
          "[CJL] compute/apply(ms)",
          (t1 - t0).toFixed(2),
          (t2 - t1).toFixed(2)
        );
      } catch (e) {}
    }
  });
}

function computeDisabledKeys(state) {
  const disabled = {};
  if (state.mode === "char") return disabled;
  const pool = state.radicalPools[state.activeCategoryKey] || [];
  const allowed = {};
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    allowed[entry.charAt(entry.length - 1)] = true;
  }
  const labels = keyboardView.getOriginalLabels();
  for (const a in labels) {
    if (!Object.hasOwn(labels, a)) continue;
    if (!allowed[a]) disabled[a] = true;
  }
  return disabled;
}

// Public API mirroring old questCheck
export const controller = {
  check: function (input) {
    const mode = app.state.mode;
    // 單字 quests are still loading
    if (mode === "char" && !app.char.current) return false;
    // A key during the pause on a finished glyph starts the next quest
    if (mode === "char" && app.char.pauseTimer) endCharPause();
    const index = stateApi.compareInput(app.state, input);
    const completed = index >= app.state.nowCharacter.length;
    logTypedKey(app.lastInput, input, index);
    if (mode === "radical") {
      if (
        !app.radicalRound ||
        app.radicalRound.letter !== app.state.nowCharacter
      ) {
        app.radicalRound = {
          letter: app.state.nowCharacter,
          wrongCounted: false,
          roundAdjusted: false,
        };
      }
      applyRoundAdjustment({
        mode: "radical",
        entityId: app.state.nowCharacter,
        completed: completed,
        input: input,
        compareIndex: index,
        roundState: app.radicalRound,
      });
    }
    if (mode === "aux") {
      const current = app.aux.current || null;
      const currentZili = current && current.ziliFile;
      if (current && currentZili) {
        applyRoundAdjustment({
          mode: "aux",
          entityId: currentZili,
          completed: completed,
          input: input,
          compareIndex: index,
          roundState: current,
        });
      }
    }
    if (completed) {
      if (mode === "aux") {
        // Immediately pick a new aux zili
        selectAndRenderNextAux();
        input = "";
      } else if (mode === "radical") {
        // Weighted pick for radical mode
        selectAndRenderNextRadical();
        input = "";
      } else {
        // Show the fully coloured glyph a moment before the next quest
        startCharPause();
        app.lastInput = "";
        updateIndicators(input);
        return completed;
      }
    }

    // Radical and aux modes clear the input bar after every key
    app.lastInput = mode === "char" ? input : "";
    updateIndicators(input);
    return completed;
  },
  setMode: function (isRadicalMode, categoryKey) {
    const res = stateApi.setMode(app.state, {
      mode: isRadicalMode ? "radical" : "char",
      categoryKey: categoryKey,
    });
    cancelCharPause();
    app.state = res.state;
    app.lastInput = "";

    if (app.state.mode === "radical") {
      // Register category letters so totals are accurate, then weighted pick
      const pool = constants.RADICAL_POOLS[app.state.activeCategoryKey] || [];
      try {
        const letters = [];
        for (let i = 0; i < pool.length; i++) {
          const entry = pool[i];
          letters.push(entry.charAt(entry.length - 1));
        }
        if (letters.length) registerQuestCharacters("radical", letters);
      } catch (e) {}
      selectAndRenderNextRadical();
    } else {
      selectAndRenderNextChar();
    }

    // Update keyboard disabled keys and clear hint when entering radical mode
    updateIndicators("");
    try {
      setAuxPanelVisible(false);
    } catch (e) {}
  },
  setAuxMode: async function (categoryKey) {
    cancelCharPause();
    await ensureAuxDataLoaded();
    // In aux mode, set unified mode to 'aux'
    const res = stateApi.setMode(app.state, {
      mode: "aux",
      categoryKey: categoryKey,
    });
    app.state = res.state;
    app.lastInput = "";
    app.state.activeCategoryKey =
      categoryKey || app.state.activeCategoryKey || "philosophy";
    // Register candidates for this category once per switch
    try {
      const candidates = collectAllowedZiliFilesForCategory(
        app.state.activeCategoryKey
      );
      if (candidates && candidates.length) {
        registerQuestCharacters("aux", candidates);
      }
    } catch (e) {}
    selectAndRenderNextAux();
    // Ensure panel stays hidden until first wrong input
    try {
      applyAuxDetails({
        show: false,
        fuzhuFiles: app.aux.current ? app.aux.current.fuzhuFiles : [],
        currentFuzhuIndex: app.aux.current ? app.aux.current.fuzhuIndex : -1,
        shuoMingHtml: app.aux.current ? app.aux.current.shuoMingHtml : "",
      });
      setAuxPanelVisible(true);
    } catch (e) {}
    updateIndicators("");
  },
  setCodeHidden: function (isCodeHidden) {
    app.isCodeHidden = !!isCodeHidden;
    writeIsCodeHidden(app.isCodeHidden);
    questBarView.setCodeHidden(app.isCodeHidden);
    updateIndicators(app.lastInput);
  },
  isCodeHidden: function () {
    return app.isCodeHidden;
  },
  isRadical: function () {
    return !!app.state && app.state.mode !== "char";
  },
  toggleLayout: function () {
    app.isEnglishLayout = !app.isEnglishLayout;
    keyboardView.renderKeyboardLabels({
      isEnglishLayout: app.isEnglishLayout,
      originalLabels: app.originalLabels,
    });
  },
  getOriginalLabels: function () {
    return app.originalLabels;
  },
  openReview: function () {
    // Start on the last key typed for the current 單字 quest, if any; else
    // on the key reviewed last time
    const lastTypedKey = app.state.mode === "char" ? app.lastInput.slice(-1) : "";
    if (lastTypedKey) app.review.selectedKey = lastTypedKey;
    app.review.isOpen = true;
    setAuxReviewOpen(true);
    keyboardView.applyKeyStates({});
    return controller.selectReviewKey(app.review.selectedKey);
  },
  closeReview: function () {
    app.review.isOpen = false;
    setAuxReviewOpen(false);
    applySelectedKey(null);
    updateIndicators(app.lastInput);
  },
  isReviewOpen: function () {
    return app.review.isOpen;
  },
  selectReviewKey: async function (letter) {
    app.review.selectedKey = letter;
    applySelectedKey(letter);
    // A later key press, or closing, wins over this one
    const isStale = () =>
      !app.review.isOpen || app.review.selectedKey !== letter;
    if (!app.aux.data) {
      renderAuxReviewMessage(AUX_REVIEW_TEXT.loading);
      try {
        await ensureAuxDataLoaded();
      } catch (e) {
        if (!isStale()) renderAuxReviewMessage(AUX_REVIEW_TEXT.loadFailed);
        return;
      }
    }
    if (isStale()) return;
    const def = app.aux.letterToRows[letter];
    renderAuxReview({
      letter: letter,
      radicalChar: def?.cangjieChar || app.originalLabels[letter] || "",
      rows: def?.rows || [],
    });
  },
  setDebug: function (enabled) {
    debugEnabled = !!enabled;
  },
};

export function wireEvents() {
  const SEL = constants.SELECTORS || {};
  const CL = constants.CLASSES || {};
  const TIMINGS = constants.TIMINGS || {};
  const inputEl = document.querySelector(SEL.inputBar);
  const modeSelect = document.querySelector(SEL.modeSelect);
  const categorySelect = document.querySelector(SEL.categorySelect);
  const toggleLayoutBtn = document.querySelector(SEL.toggleLayout);
  const toggleVisibilityBtn = document.querySelector(SEL.toggleVisibilityBtn);
  const toggleCodeBtn = document.querySelector(SEL.toggleCodeBtn);
  const keyboardEl = document.querySelector(SEL.keyboardMap);

  if (inputEl) {
    // On-screen keys type into the (visually hidden) input bar, so tapping
    // and physical typing go through the same input handler
    bindKeyTapHandler(function (key) {
      const previous = inputEl.value;
      inputEl.value =
        key === BACKSPACE_KEY
          ? previous.slice(0, -1)
          : previous + key;
      if (inputEl.value !== previous)
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    });

    inputEl.addEventListener("input", function () {
      // Accept uppercase (Shift / Caps Lock) by treating it as lowercase
      let string = (this.value || "").toLowerCase();
      if (constants.INVALID_KEY_REGEX.test(string)) string = "";
      if (controller.isReviewOpen()) {
        // 查字形: the key picks a 倉頡字母 instead of answering the quest
        this.value = "";
        const letter = string.slice(-1);
        if (letter) controller.selectReviewKey(letter);
        return;
      }
      if (this.value !== string) this.value = string;
      const completed = controller.check(string);
      if (app.state.mode === "aux" || app.state.mode !== "char" || completed)
        this.value = "";
    });
  }

  // The code is only shown in 單字 mode, so the toggle is too
  function syncCodeToggleState() {
    if (!toggleCodeBtn) return;
    const isCharMode = app.state.mode === "char";
    const isCodeHidden = controller.isCodeHidden();
    toggleCodeBtn.textContent = isCodeHidden
      ? CODE_TOGGLE_TEXT.show
      : CODE_TOGGLE_TEXT.hide;
    toggleCodeBtn.setAttribute("aria-pressed", String(isCodeHidden));
    toggleCodeBtn.disabled = !isCharMode;
    toggleCodeBtn.title = isCharMode ? "" : CODE_TOGGLE_TEXT.disabledTitle;
  }
  if (toggleCodeBtn) {
    toggleCodeBtn.addEventListener("click", () => {
      controller.setCodeHidden(!controller.isCodeHidden());
      syncCodeToggleState();
      inputEl?.focus();
    });
  }

  async function applyModeChange() {
    const modeValue = modeSelect && modeSelect.value;
    const isRadical = modeValue === "radical";
    const isAux = modeValue === "aux";
    if (categorySelect) categorySelect.disabled = !(isRadical || isAux);
    const cat = (categorySelect && categorySelect.value) || "philosophy";
    if (isAux) {
      await controller.setAuxMode(cat);
    } else {
      controller.setMode(!!isRadical, cat);
    }
    try {
      setAuxPanelVisible(isAux);
    } catch (e) {}
    syncCodeToggleState();
    if (inputEl) {
      inputEl.value = "";
      inputEl.focus();
    }
  }
  if (modeSelect) modeSelect.addEventListener("change", applyModeChange);
  if (categorySelect)
    categorySelect.addEventListener("change", applyModeChange);
  applyModeChange();

  if (toggleLayoutBtn) {
    toggleLayoutBtn.addEventListener("click", function () {
      controller.toggleLayout();
      if (inputEl) inputEl.focus();
    });
  }

  if (toggleVisibilityBtn && keyboardEl) {
    function syncVisibilityState() {
      const isHidden = keyboardEl.classList.contains(CL.hidden);
      toggleVisibilityBtn.textContent = isHidden ? "顯示鍵盤" : "隱藏鍵盤";
      if (toggleLayoutBtn) toggleLayoutBtn.disabled = isHidden;
      keyboardEl.setAttribute("aria-hidden", String(isHidden));
      toggleVisibilityBtn.setAttribute("aria-pressed", String(!isHidden));
      toggleVisibilityBtn.setAttribute(
        "aria-controls",
        keyboardEl.id || "keyboardMap"
      );
    }
    syncVisibilityState();
    toggleVisibilityBtn.addEventListener("click", function () {
      keyboardEl.classList.toggle(CL.hidden);
      syncVisibilityState();
      if (inputEl) inputEl.focus();
    });
  }

  const toggleReviewBtn = document.querySelector(SEL.toggleReviewBtn);
  const auxReviewEl = document.querySelector(SEL.auxReview);
  if (toggleReviewBtn && auxReviewEl) {
    function setReviewOpen(isOpen) {
      if (isOpen === controller.isReviewOpen()) return;
      if (isOpen) {
        // Set any half-typed 單字 code aside; it comes back on close
        if (inputEl) inputEl.value = "";
        controller.openReview();
      } else {
        controller.closeReview();
        if (inputEl) inputEl.value = app.state.mode === "char" ? app.lastInput : "";
      }
      toggleReviewBtn.textContent = isOpen
        ? AUX_REVIEW_TEXT.close
        : AUX_REVIEW_TEXT.open;
      toggleReviewBtn.setAttribute("aria-pressed", String(isOpen));
      inputEl?.focus();
    }
    toggleReviewBtn.setAttribute("aria-controls", auxReviewEl.id);
    toggleReviewBtn.addEventListener("click", () =>
      setReviewOpen(!controller.isReviewOpen())
    );
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !controller.isReviewOpen()) return;
      // A modal dialog (e.g. 統計) handles its own Escape
      if (document.querySelector("dialog:modal")) return;
      setReviewOpen(false);
    });
  }

  const openStatsBtn = document.querySelector(SEL.openStatsBtn);
  const statsDialog = document.querySelector(SEL.statsDialog);
  if (openStatsBtn && statsDialog) {
    openStatsBtn.addEventListener("click", () => {
      renderStats(app.originalLabels);
      statsDialog.showModal();
    });
    statsDialog
      .querySelector(SEL.statsClearBtn)
      ?.addEventListener("click", () => {
        if (!window.confirm(STATS_TEXT.clearConfirm)) return;
        clearKeystrokeLog();
        renderStats(app.originalLabels);
      });
    // Back to typing once the stats are closed
    statsDialog.addEventListener("close", () => inputEl?.focus());
    // closedby="any" is unsupported in Safari: close on backdrop clicks there
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      statsDialog.addEventListener("click", (event) => {
        if (event.target !== statsDialog) return;
        const rect = statsDialog.getBoundingClientRect();
        const isInside =
          rect.top <= event.clientY &&
          event.clientY <= rect.bottom &&
          rect.left <= event.clientX &&
          event.clientX <= rect.right;
        if (!isInside) statsDialog.close();
      });
    }
  }

  // Overlay handling
  if (keyboardEl) {
    let overlay = keyboardEl.querySelector(".focus-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.className = "focus-overlay";
      overlay.textContent = "點擊這裡以繼續輸入";
      keyboardEl.appendChild(overlay);
    }
    let overlayShowTimer = null;
    function showOverlayIfStillBlurred() {
      const isFocused = document.activeElement === inputEl;
      keyboardEl.classList.toggle(CL.noFocus, !isFocused);
    }
    function scheduleOverlayShow() {
      if (overlayShowTimer) {
        clearTimeout(overlayShowTimer);
        overlayShowTimer = null;
      }
      overlayShowTimer = setTimeout(
        function () {
          overlayShowTimer = null;
          showOverlayIfStillBlurred();
        },
        typeof TIMINGS.overlayDelayMs === "number"
          ? TIMINGS.overlayDelayMs
          : 200
      );
    }
    if (inputEl) {
      inputEl.addEventListener("focus", function () {
        if (overlayShowTimer) {
          clearTimeout(overlayShowTimer);
          overlayShowTimer = null;
        }
        keyboardEl.classList.remove(CL.noFocus);
      });
      inputEl.addEventListener("blur", scheduleOverlayShow);
    }
    // Clicking the on-screen keyboard must not steal focus from the input.
    // Cancelling mousedown keeps the currently focused element focused.
    keyboardEl.addEventListener("mousedown", function (event) {
      event.preventDefault();
    });
    overlay.addEventListener("click", function () {
      if (overlayShowTimer) {
        clearTimeout(overlayShowTimer);
        overlayShowTimer = null;
      }
      if (inputEl) inputEl.focus();
      keyboardEl.classList.remove(CL.noFocus);
    });
    showOverlayIfStillBlurred();
    bindKeyboardResize(keyboardEl);
  }
}

// ===== Aux helpers =====

// Callers that arrive while a load is in flight (e.g. keys pressed quickly
// in 查字形) share it; a failed load is forgotten so the next call retries
let auxDataLoad = null;

function ensureAuxDataLoaded() {
  if (app.aux.data) return Promise.resolve(app.aux.data);
  auxDataLoad ??= loadAuxData().catch((error) => {
    auxDataLoad = null;
    throw error;
  });
  return auxDataLoad;
}

async function loadAuxData() {
  const [json, , similarFormGroups, formSlots, componentLabels] = await Promise.all([
    fetch(AUX_JSON_PATH).then((res) => res.json()),
    loadAuxSvgBundle(),
    loadSimilarFormGroups(),
    fetch(AUX_FORM_SLOTS_JSON_PATH).then((res) => res.json()),
    fetch(COMPONENT_LABELS_JSON_PATH).then((res) => res.json()),
  ]);
  // Set together, so no caller sees data without its lookup tables
  app.aux.letterToRows = buildLetterToRows(json);
  app.aux.similarFormGroups = similarFormGroups;
  app.aux.formPlaces = buildFormPlaces(app.aux.letterToRows);
  setCharQuests(buildCharQuests(formSlots, componentLabels));
  app.aux.data = json || {};
  return app.aux.data;
}

// ===== 單字 quests =====

function setCharQuests(quests) {
  app.char.questById = new Map(quests.map((quest) => [quest.id, quest]));
  const ids = quests.map((quest) => quest.id);
  app.state.defaultCharacterArray = ids;
  if (app.state.mode === "char") app.state.characterArray = ids.slice();
}

/** Pick a 單字 quest; its glyph is drawn once loaded */
function selectAndRenderNextChar() {
  const pick = stateApi.pickRandomCharacter(app.state);
  app.state = pick.state;
  const quest = app.char.questById.get(pick.character) || null;
  if (!quest) return;
  app.char.current = quest;
  app.state.nowCharacter = quest.code;
  app.attemptId = createAttemptId();
  const glyph = app.char.glyphById.get(quest.id);
  renderCharQuest(quest, glyph);
  if (glyph) return;
  loadQuestGlyph(quest.id)
    .then((loaded) => {
      // Still the same quest: redraw it with its glyph, keeping what was typed
      if (app.char.current !== quest) return;
      renderCharQuest(quest, loaded);
      updateIndicators(app.lastInput);
    })
    .catch(() => {});
}

function startCharPause() {
  cancelCharPause();
  app.char.pauseTimer = setTimeout(endCharPause, TIMINGS.charCompletePauseMs);
}

function cancelCharPause() {
  clearTimeout(app.char.pauseTimer);
  app.char.pauseTimer = null;
}

function endCharPause() {
  cancelCharPause();
  selectAndRenderNextChar();
  updateIndicators(app.lastInput);
}

function renderCharQuest(quest, glyph) {
  questBarView.renderQuestCharacter({
    radical: "",
    mappedLabels: mapLabels(quest.code, app.originalLabels),
    isRadicalMode: false,
    glyph: glyph || null,
    glyphLabel: quest.label,
    keyColors: QUEST_GLYPH_COLORS.keys,
  });
}

async function loadQuestGlyph(file) {
  if (!app.char.glyphById.has(file)) {
    app.char.glyphById.set(file, parseGlyph(await auxSvgText(file)));
  }
  return app.char.glyphById.get(file);
}

function applyCharGlyphColors(input) {
  const mistakeIndex = stateApi.compareInput(app.state, input);
  const progress = {
    rightCount: Math.min(mistakeIndex, input.length),
    wrongAt: mistakeIndex < input.length ? mistakeIndex : null,
  };
  applyQuestGlyphColors((slot) => colorOfGlyphSlot(slot, progress, QUEST_GLYPH_COLORS));
}

function findCurrentCharMistakeHint(input) {
  return findCharMistakeHint({
    input: input,
    mistakeIndex: stateApi.compareInput(app.state, input),
    forms: app.char.current?.forms,
    formPlaces: app.aux.formPlaces,
  });
}

function applyCharMistakeHint(input) {
  const hint = findCurrentCharMistakeHint(input);
  const similarForms = hint ? buildSimilarFormRows(hint.form, hint.typedKey) : [];
  const isShown = isCharMistakeHintShown({
    hint: hint,
    similarFormCount: similarForms.length,
    isCodeHidden: app.isCodeHidden,
  });
  if (!isShown) {
    setAuxPanelVisible(false);
    return;
  }
  applyAuxDetails({
    show: true,
    fuzhuFiles: hint.place.fuzhuFiles,
    currentFuzhuIndex: hint.place.fuzhuIndex,
    shuoMingHtml: hint.place.shuoMingHtml,
    similarForms: similarForms,
  });
  setAuxPanelVisible(true);
}

// The SVG bundle is built at deploy time; without it (e.g. local dev) the
// images are fetched one file at a time instead
async function loadAuxSvgBundle() {
  try {
    const res = await fetch(AUX_SVG_BUNDLE_PATH);
    if (res.ok) setAuxSvgBundle(await res.json());
  } catch (e) {}
}

// 相近字形辨析 is a supplementary hint: aux mode still works without it.
// Self-written groups either extend a wikibook group or are added after them.
async function loadSimilarFormGroups() {
  const [wikibookGroups, ownGroups] = await Promise.all(
    [SIMILAR_FORMS_JSON_PATH, OWN_SIMILAR_FORMS_JSON_PATH].map(
      loadSimilarFormGroupFile
    )
  );
  return mergeSimilarFormGroups(wikibookGroups, ownGroups);
}

async function loadSimilarFormGroupFile(path) {
  try {
    const res = await fetch(path);
    const groups = await res.json();
    return Array.isArray(groups) ? groups : [];
  } catch (e) {
    return [];
  }
}

/**
 * Rows for the 相近字形辨析 comparison when the wrong key belongs to a
 * look-alike of the target auxiliary form; empty when it does not.
 */
function buildSimilarFormRows(targetFile, typedKey) {
  const comparison = findSimilarFormsComparison(
    app.aux.similarFormGroups,
    targetFile,
    typedKey
  );
  if (!comparison) return [];
  const toRow = (form, isTarget) => ({
    shape: form.shape,
    codeLabel: mapLabels(form.code, app.originalLabels).join(""),
    shuoMing: form.shuo_ming,
    isTarget: isTarget,
  });
  return [
    toRow(comparison.target, true),
    ...comparison.confusedForms.map((form) => toRow(form, false)),
  ];
}

// ===== Radical weighting helpers =====

function selectAndRenderNextRadical() {
  const categoryKey = app.state.activeCategoryKey || "philosophy";
  const pool = constants.RADICAL_POOLS[categoryKey] || [];
  if (!pool || pool.length === 0) return;
  const letters = [];
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    letters.push(entry.charAt(entry.length - 1));
  }
  if (letters.length === 0) return;
  const lastLetter =
    app.state.mode === "radical" ? app.state.nowCharacter : null;
  const letter = weightedPickAvoidRepeat("radical", letters, lastLetter);
  // Find the radical glyph for the chosen letter
  let radicalChar = "";
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    if (entry.charAt(entry.length - 1) === letter) {
      radicalChar = entry.charAt(0);
      break;
    }
  }
  app.state.nowCharacter = letter;
  app.attemptId = createAttemptId();
  app.radicalRound = {
    letter: letter,
    wrongCounted: false,
    roundAdjusted: false,
  };
  questBarView.renderQuestCharacter({
    radical: radicalChar,
    mappedLabels: mapLabels(app.state.nowCharacter, app.originalLabels),
    isRadicalMode: true,
  });
}

function buildLetterToRows(data) {
  const map = {};
  for (const upper in data) {
    if (!Object.hasOwn(data, upper)) continue;
    const key = String(upper).toUpperCase();
    const letter = key.toLowerCase();
    const def = data[upper] || {};
    const rows = def.rows || [];
    map[letter] = { cangjieChar: def.cangjie_char || "", rows: rows };
  }
  return map;
}

function selectAuxLetterFromCategory(categoryKey) {
  const pool = constants.RADICAL_POOLS[categoryKey] || [];
  const candidates = [];
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    const letter = entry.charAt(entry.length - 1);
    if (app.aux.letterToRows && app.aux.letterToRows[letter]) {
      candidates.push(letter);
    }
  }
  if (candidates.length === 0) return null;
  const last = app.aux.current && app.aux.current.letter;
  let next = pickWeightedCharacter("aux", candidates);
  if (candidates.length > 1 && last && next === last) {
    next = pickWeightedCharacter("aux", candidates);
  }
  return next;
}

function selectAuxQuestionForLetter(letter) {
  const def = app.aux.letterToRows && app.aux.letterToRows[letter];
  if (!def) return null;
  const rows = def.rows || [];
  const candidates = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const fuzhus = row && row.fuzhu_zixing ? row.fuzhu_zixing : [];
    let totalZili = 0;
    for (let j = 0; j < fuzhus.length; j++) {
      const z = (fuzhus[j] && fuzhus[j].zili) || [];
      totalZili += z.length;
    }
    if (totalZili > 0) candidates.push(i);
  }
  if (candidates.length === 0) return null;
  const rowIndex = candidates[Math.floor(Math.random() * candidates.length)];
  const row = rows[rowIndex];
  const fuzhus = row.fuzhu_zixing || [];
  const fuzhuChoices = [];
  for (let j = 0; j < fuzhus.length; j++) {
    const z = (fuzhus[j] && fuzhus[j].zili) || [];
    if (z.length > 0) fuzhuChoices.push(j);
  }
  const fuzhuIndex =
    fuzhuChoices[Math.floor(Math.random() * fuzhuChoices.length)];
  const ziliArr = (fuzhus[fuzhuIndex] && fuzhus[fuzhuIndex].zili) || [];
  const ziliIndex = Math.floor(Math.random() * ziliArr.length);
  const ziliFile = ziliArr[ziliIndex].file;
  const fuzhuFiles = fuzhus.map(function (f) {
    return f.file;
  });
  const shuoMingHtml = row.shuo_ming || "";
  return {
    letter: letter,
    radicalChar: def.cangjieChar,
    rowIndex: rowIndex,
    fuzhuIndex: fuzhuIndex,
    ziliIndex: ziliIndex,
    ziliFile: ziliFile,
    fuzhuFiles: fuzhuFiles,
    shuoMingHtml: shuoMingHtml,
  };
}

function collectAllowedZiliFilesForCategory(categoryKey, excludeLetter) {
  const pool = constants.RADICAL_POOLS[categoryKey] || [];
  const files = [];
  const seen = Object.create(null);
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    const letter = entry.charAt(entry.length - 1);
    if (excludeLetter && letter === excludeLetter) continue;
    const def = app.aux.letterToRows && app.aux.letterToRows[letter];
    if (!def) continue;
    const rows = def.rows || [];
    for (let r = 0; r < rows.length; r++) {
      const fuzhus =
        rows[r] && rows[r].fuzhu_zixing ? rows[r].fuzhu_zixing : [];
      for (let f = 0; f < fuzhus.length; f++) {
        const zarr = (fuzhus[f] && fuzhus[f].zili) || [];
        for (let z = 0; z < zarr.length; z++) {
          const file = zarr[z] && zarr[z].file;
          if (file && !seen[file]) {
            seen[file] = true;
            files.push(String(file));
          }
        }
      }
    }
  }
  return files;
}

function findAuxDetailByZili(ziliFile) {
  const map = app.aux.letterToRows || {};
  for (const letter in map) {
    if (!Object.hasOwn(map, letter)) continue;
    const def = map[letter] || {};
    const rows = def.rows || [];
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const fuzhus = row && row.fuzhu_zixing ? row.fuzhu_zixing : [];
      for (let f = 0; f < fuzhus.length; f++) {
        const zarr = (fuzhus[f] && fuzhus[f].zili) || [];
        for (let z = 0; z < zarr.length; z++) {
          const zfile = zarr[z] && zarr[z].file;
          if (zfile === ziliFile) {
            const fuzhuFiles = fuzhus.map(function (fx) {
              return fx.file;
            });
            return {
              letter: letter,
              radicalChar: def.cangjieChar,
              rowIndex: r,
              fuzhuIndex: f,
              ziliIndex: z,
              ziliFile: ziliFile,
              fuzhuFiles: fuzhuFiles,
              shuoMingHtml: row.shuo_ming || "",
            };
          }
        }
      }
    }
  }
  return null;
}

function selectAndRenderNextAux() {
  const categoryKey = app.state.activeCategoryKey || "philosophy";
  const lastLetter = app.aux.current && app.aux.current.letter;
  const fullCandidates = collectAllowedZiliFilesForCategory(categoryKey);
  if (!fullCandidates || fullCandidates.length === 0) return;
  let candidates = collectAllowedZiliFilesForCategory(categoryKey, lastLetter);
  if (!candidates || candidates.length === 0) candidates = fullCandidates;
  const lastZili = app.aux.current && app.aux.current.ziliFile;
  const pickZili = weightedPickAvoidRepeat("aux", candidates, lastZili);
  const detail = findAuxDetailByZili(pickZili);
  if (!detail) return;
  app.aux.current = detail;
  app.aux.current.wrongCounted = false;
  app.aux.current.roundAdjusted = false;
  // For indicator logic, set code to the single letter
  app.state.nowCharacter = detail.letter;
  app.attemptId = createAttemptId();
  // Render zili SVG only in the quest box (no radical text)
  const mapped = mapLabels(app.state.nowCharacter, app.originalLabels);
  questBarView.renderQuestCharacter({
    radical: "",
    mappedLabels: mapped,
    isRadicalMode: true,
    isAuxMode: true,
    auxZiliFile: detail.ziliFile,
  });
  // Hide aux panel by default on fresh pick
  try {
    applyAuxDetails({
      show: false,
      fuzhuFiles: detail.fuzhuFiles || [],
      currentFuzhuIndex: detail.fuzhuIndex,
      shuoMingHtml: detail.shuoMingHtml || "",
    });
  } catch (e) {}
}
