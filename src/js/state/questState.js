// Pure quest state and logic (no DOM). All functions are side-effect free.

/**
 * initializeState
 * @param {Object} args
 * @param {string[]} args.defaultCharacterArray - full list
 * @param {Object} args.radicalPools - pools keyed by category
 * @returns {Object} state
 */
export function initializeState(args) {
  const defaultCharacterArray = (args && args.defaultCharacterArray) || [];
  const radicalPools = (args && args.radicalPools) || {};
  return {
    defaultCharacterArray: defaultCharacterArray.slice(),
    characterArray: defaultCharacterArray.slice(),
    radicalPools: radicalPools,
    nowCharacter: "",
    // Unified mode: 'char' | 'radical' | 'aux'
    mode: "char",
    lastPickedCharacter: null,
    activeCategoryKey: "philosophy",
  };
}

/**
 * parseCharacterList: one "字code" entry per line; blank lines (such as the
 * trailing newline before </pre>) are dropped, since an empty entry would
 * show as an empty quest
 * @param {string} text
 * @returns {string[]}
 */
export function parseCharacterList(text) {
  if (typeof text !== "string") return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * pickRandomCharacter
 * @param {Object} state
 * @returns {{state: Object, character: string}}
 */
export function pickRandomCharacter(state) {
  const items = state.characterArray;
  const total = items.length;
  if (total <= 0) {
    return { state: state, character: "" };
  }

  let idx = Math.floor(Math.random() * total);
  if (total > 1 && state.lastPickedCharacter !== null) {
    if (items[idx] === state.lastPickedCharacter) {
      idx = (idx + 1 + Math.floor(Math.random() * (total - 1))) % total;
    }
  }

  const character = items[idx];
  const next = Object.assign({}, state, { lastPickedCharacter: character });
  return { state: next, character: character };
}

/**
 * compareInput: index of first mismatch, or full length if equal
 * @param {Object} state
 * @param {string} input
 * @returns {number}
 */
export function compareInput(state, input) {
  const code = state.nowCharacter;
  for (let i = 0, l = code.length; i < l; i++) {
    if (input.charAt(i) !== code.charAt(i)) return i;
  }
  return code.length;
}

/**
 * computeIndicators
 * @param {Object} state
 * @param {string} input
 * @returns {{right:number[], wrong:number[], cursorIndex:number, hintKey:string|null, radicalWrong:boolean}}
 */
export function computeIndicators(state, input) {
  const code = state.nowCharacter;
  const index = compareInput(state, input);
  const right = [];
  const wrong = [];
  // Cursor behavior:
  // - Normal mode: cursor moves to one position after current input.
  //   If input exceeds code length, do NOT clamp to the last slot, since that would
  //   visually override the wrong indicator. Instead, signal "no cursor" with -1.
  // - Radical mode: keep cursor at the first slot (like original behavior).
  let cursorIndex;
  if (state.mode !== "char") {
    cursorIndex = Math.min(1, code.length);
  } else {
    const desired = (input ? input.length : 0) + 1;
    cursorIndex = desired > code.length ? -1 : desired;
  }
  let hintKey = null;
  let radicalWrong = false;

  if (state.mode === "char") {
    for (let i = 0; i < index; i++) right.push(i);
    for (let j = index; j < input.length && j < code.length; j++) wrong.push(j);
    hintKey = code.charAt(index) || null;
  } else {
    // Radical mode: highlight only when wrong, and show the radical hint
    if (input && input.length > index) {
      radicalWrong = true;
      hintKey = code.charAt(0) || null;
    } else if (!input) {
      radicalWrong = false;
      hintKey = null;
    }
    // right/wrong arrays unused by view in radical mode but keep shape
  }

  return {
    right: right,
    wrong: wrong,
    cursorIndex: cursorIndex,
    hintKey: hintKey,
    radicalWrong: radicalWrong,
  };
}

/**
 * maskIndicatorsForHiddenCode: char-mode indicators that do not leak the
 * code length. Wrong slots and the cursor follow what was typed (capped at
 * slotCount) instead of stopping at the end of the code.
 * @param {{right:number[]}} indicators - from computeIndicators
 * @param {string} input
 * @param {number} slotCount - code slots on screen
 * @returns {Object} indicators with wrong, cursorIndex and hintKey replaced
 */
export function maskIndicatorsForHiddenCode(indicators, input, slotCount) {
  const typedCount = Math.min((input || "").length, slotCount);
  const wrong = [];
  for (let i = indicators.right.length; i < typedCount; i++) wrong.push(i);
  const cursorIndex = typedCount < slotCount ? typedCount + 1 : -1;
  return { ...indicators, wrong, cursorIndex, hintKey: null };
}

/**
 * setMode
 * @param {Object} state
 * @param {{isRadicalMode:boolean, categoryKey:string}} args
 * @returns {{state:Object, activePool:string[]}}
 */
export function setMode(state, args) {
  const mode =
    (args && args.mode) || (args && args.isRadicalMode ? "radical" : "char");
  const categoryKey = (args && args.categoryKey) || "philosophy";
  const next = Object.assign({}, state, {
    mode: mode,
    activeCategoryKey: categoryKey,
    lastPickedCharacter: null,
  });
  if (mode === "radical") {
    const pool = (state.radicalPools && state.radicalPools[categoryKey]) || [];
    next.characterArray = pool.slice();
    return { state: next, activePool: pool.slice() };
  } else if (mode === "char") {
    next.characterArray = state.defaultCharacterArray.slice();
    return { state: next, activePool: [] };
  } else {
    // 'aux' mode: state machine for characters is driven by controller; keep array untouched
    next.characterArray = state.defaultCharacterArray.slice();
    return { state: next, activePool: [] };
  }
}
