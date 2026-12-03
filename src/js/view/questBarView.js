// Quest bar view: renders radical + mapped labels and applies indicators

import { CLASSES, SELECTORS } from "../constants.js";
import { auxSvgUrl } from "./auxSvgSource.js";

let dom = null;
const prevState = {
  right: [],
  wrong: [],
  cursorIndex: null,
  radicalWrong: false,
  typedLabels: [],
};
// 隱藏字碼: only the keys typed right are revealed, wrong keys show what was
// typed and the rest stay blank (the cursor underline marks the next key), so
// the code length stays secret
const codeMask = {
  isCodeHidden: false,
  isRadicalMode: false,
  labels: [],
};
function ensureDomCache() {
  if (dom) return dom;
  const container = document.querySelector(SELECTORS.questAlphabet);
  const children = container ? container.children : [];
  dom = { container: container, slots: children };
  return dom;
}

/**
 * renderQuestCharacter
 * @param {{radical:string, mappedLabels:string[], isRadicalMode:boolean, isAuxMode?:boolean, auxZiliFile?:string, isCodeHidden?:boolean}} args
 */
export function renderQuestCharacter(args) {
  ensureDomCache();
  const radical = (args && args.radical) || "";
  const mappedLabels = (args && args.mappedLabels) || [];
  const isRadicalMode = !!(args && args.isRadicalMode);
  const isAuxMode = !!(args && args.isAuxMode);
  const auxZiliFile = args && args.auxZiliFile;
  codeMask.isRadicalMode = isRadicalMode;
  codeMask.labels = mappedLabels.slice();
  if (args && typeof args.isCodeHidden === "boolean")
    codeMask.isCodeHidden = args.isCodeHidden;

  if (!dom.container || !dom.slots || dom.slots.length === 0) return;
  if (dom.slots[0]) {
    const slot = dom.slots[0];
    // Clear existing content
    while (slot.firstChild) slot.removeChild(slot.firstChild);
    if (isAuxMode && typeof auxZiliFile === "string" && auxZiliFile) {
      const img = document.createElement("img");
      img.alt = auxZiliFile;
      img.decoding = "async";
      img.src = auxSvgUrl(auxZiliFile);
      slot.appendChild(img);
    } else {
      // Non-aux: render radical text glyph
      slot.appendChild(document.createTextNode(radical));
    }
    // Always clear radical-wrong state when a new character is rendered
    slot.classList.remove(CLASSES.radicalWrong);
  }

  // Reset previous indicator cache when a new character is rendered
  prevState.right = [];
  prevState.wrong = [];
  prevState.cursorIndex = null;
  prevState.radicalWrong = false;
  prevState.typedLabels = [];

  for (let i = 1; i < dom.slots.length; i++) {
    dom.slots[i].classList.remove(CLASSES.right, CLASSES.wrong, CLASSES.cursor);
  }
  renderCodeLabels();
  dom.container.classList.add(CLASSES.ready);
}

/**
 * setCodeHidden: mask (or unmask) the code of the current character in place
 * @param {boolean} isCodeHidden
 */
export function setCodeHidden(isCodeHidden) {
  ensureDomCache();
  codeMask.isCodeHidden = !!isCodeHidden;
  renderCodeLabels();
}

// Fill the code slots from the labels, or mask them when the code is hidden
function renderCodeLabels() {
  if (!dom || !dom.slots) return;
  const isMasking = codeMask.isCodeHidden && !codeMask.isRadicalMode;
  // Reserve room for every slot, since empty slots would collapse
  dom.container.classList.toggle(
    CLASSES.fixedCodeSlots,
    !codeMask.isRadicalMode
  );
  const revealed = new Set(prevState.right);
  const wrong = new Set(prevState.wrong);
  for (let i = 1; i < dom.slots.length; i++) {
    const el = dom.slots[i];
    const codeIndex = i - 1;
    const label = codeMask.labels[codeIndex] || "";
    // 單字 mode keeps every slot so toggling 隱藏字碼 never shifts the
    // layout; the other modes show no code, so their slots are hidden
    el.hidden = codeMask.isRadicalMode;
    if (codeMask.isRadicalMode) el.textContent = "";
    else if (!isMasking || revealed.has(codeIndex)) el.textContent = label;
    else if (wrong.has(codeIndex))
      el.textContent = prevState.typedLabels[codeIndex] || "";
    else el.textContent = "";
  }
}

/**
 * applyQuestIndicators
 * @param {{right:number[], wrong:number[], cursorIndex:number, radicalWrong:boolean, typedLabels?:string[]}} data
 *   typedLabels: the radicals typed so far, shown on wrong slots when hidden
 */
export function applyQuestIndicators(data) {
  ensureDomCache();
  const right = (data && data.right) || [];
  const wrong = (data && data.wrong) || [];
  const cursorIndex = data && data.cursorIndex;
  const radicalWrong = !!(data && data.radicalWrong);

  // Radical wrong diff
  const first = dom.slots && dom.slots[0];
  if (first) {
    if (prevState.radicalWrong && !radicalWrong)
      first.classList.remove(CLASSES.radicalWrong);
    else if (!prevState.radicalWrong && radicalWrong)
      first.classList.add(CLASSES.radicalWrong);
  }

  // Build sets for prev and next
  const prevRightSet = {};
  for (let pr = 0; pr < prevState.right.length; pr++)
    prevRightSet[prevState.right[pr]] = true;
  const prevWrongSet = {};
  for (let pw = 0; pw < prevState.wrong.length; pw++)
    prevWrongSet[prevState.wrong[pw]] = true;
  const nextRightSet = {};
  for (let nr = 0; nr < right.length; nr++) nextRightSet[right[nr]] = true;
  const nextWrongSet = {};
  for (let nw = 0; nw < wrong.length; nw++) nextWrongSet[wrong[nw]] = true;

  // Apply diffs for right/wrong
  for (let i = 1; i < dom.slots.length; i++) {
    const el = dom.slots[i];
    const codeIndex = i - 1;
    const hadRight = !!prevRightSet[codeIndex];
    const hasRight = !!nextRightSet[codeIndex];
    if (hadRight !== hasRight) {
      if (hasRight) el.classList.add(CLASSES.right);
      else el.classList.remove(CLASSES.right);
    }
    const hadWrong = !!prevWrongSet[codeIndex];
    const hasWrong = !!nextWrongSet[codeIndex];
    if (hadWrong !== hasWrong) {
      if (hasWrong) el.classList.add(CLASSES.wrong);
      else el.classList.remove(CLASSES.wrong);
    }
    // Cursor will be handled separately
    el.classList.remove(CLASSES.cursor);
  }

  // Cursor diff
  const prevCursor = prevState.cursorIndex;
  if (prevCursor !== cursorIndex) {
    if (dom.slots[prevCursor])
      dom.slots[prevCursor].classList.remove(CLASSES.cursor);
    if (dom.slots[cursorIndex])
      dom.slots[cursorIndex].classList.add(CLASSES.cursor);
  } else if (dom.slots[cursorIndex]) {
    // Re-apply if same to ensure visibility
    dom.slots[cursorIndex].classList.add(CLASSES.cursor);
  }

  // Save for next diff
  prevState.right = right.slice();
  prevState.wrong = wrong.slice();
  prevState.cursorIndex = cursorIndex;
  prevState.radicalWrong = radicalWrong;
  prevState.typedLabels = (data && data.typedLabels) || [];

  if (codeMask.isCodeHidden) renderCodeLabels();
}
