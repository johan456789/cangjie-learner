// Quest bar view: renders radical + mapped labels and applies indicators

import { CLASSES, CSS_VARS, SELECTORS } from "../constants.js";
import { auxSvgUrl } from "./auxSvgSource.js";
import { renderLabelledGlyph } from "./glyphGeometry.js";

const SVG_NS = "http://www.w3.org/2000/svg";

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
  // 單字 SVG quest: each key's colour, for its radical once typed right
  keyColors: null,
};
// 單字 SVG quest: the inline glyph, recoloured as keys are typed
const questGlyph = {
  svg: null,
  glyph: null,
  label: null,
};
// The box centres the line box, which sits on the primary (Latin monospace)
// font's ascent/descent, but CJK glyphs fall back to another font whose
// ideographic em box rides higher, so the character looks too high. Measure
// the character's ink against the font's metrics and push it down by the
// difference, in em so it follows the font size.
const GLYPH_OFFSET_PROPERTY = CSS_VARS.glyphOffset;
const glyphOffsetCache = new Map();
let measuringContext = null;
// Canvas metrics come back in whole pixels, so measure big for precision
const MEASURE_FONT_SIZE_PX = 1000;
function measureGlyphOffsetEm(slot, character) {
  if (!character.trim()) return 0;
  const style = getComputedStyle(slot);
  const font = `${style.fontWeight} ${MEASURE_FONT_SIZE_PX}px ${style.fontFamily}`;
  const cacheKey = `${font}|${character}`;
  if (glyphOffsetCache.has(cacheKey)) return glyphOffsetCache.get(cacheKey);
  measuringContext ??= document.createElement("canvas").getContext("2d");
  const context = measuringContext;
  if (!context) return 0;
  context.font = font;
  const metrics = context.measureText(character);
  const inkCentre =
    (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  const lineBoxCentre =
    (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
  const offsetEm = (inkCentre - lineBoxCentre) / MEASURE_FONT_SIZE_PX;
  const result = Number.isFinite(offsetEm) ? offsetEm : 0;
  glyphOffsetCache.set(cacheKey, result);
  return result;
}

function ensureDomCache() {
  if (dom) return dom;
  const container = document.querySelector(SELECTORS.questAlphabet);
  const children = container ? container.children : [];
  dom = { container: container, slots: children };
  return dom;
}

/**
 * renderQuestCharacter
 * @param {{radical:string, mappedLabels:string[], isRadicalMode:boolean, isAuxMode?:boolean, auxZiliFile?:string, isCodeHidden?:boolean,
 *   glyph?:{viewBox:string, groups:Array}, glyphLabel?:Object, keyColors?:string[]}} args
 *   glyph: a 單字 字例 parsed by parseGlyph, drawn inline so applyQuestGlyphColors
 *   can colour its components by glyphLabel; keyColors colour the radicals typed right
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
  const glyph = (args && args.glyph) || null;
  codeMask.keyColors = (glyph && args.keyColors) || null;
  questGlyph.svg = null;
  questGlyph.glyph = glyph;
  questGlyph.label = glyph ? args.glyphLabel || {} : null;
  if (args && typeof args.isCodeHidden === "boolean")
    codeMask.isCodeHidden = args.isCodeHidden;

  if (!dom.container || !dom.slots || dom.slots.length === 0) return;
  if (dom.slots[0]) {
    const slot = dom.slots[0];
    // Clear existing content
    while (slot.firstChild) slot.removeChild(slot.firstChild);
    if (glyph) {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", glyph.viewBox);
      svg.setAttribute("class", CLASSES.questGlyph);
      svg.setAttribute("aria-hidden", "true");
      slot.appendChild(svg);
      slot.style.removeProperty(GLYPH_OFFSET_PROPERTY);
      questGlyph.svg = svg;
    } else if (isAuxMode && typeof auxZiliFile === "string" && auxZiliFile) {
      const img = document.createElement("img");
      img.alt = auxZiliFile;
      img.decoding = "async";
      img.src = auxSvgUrl(auxZiliFile);
      slot.appendChild(img);
      slot.style.removeProperty(GLYPH_OFFSET_PROPERTY);
    } else {
      // Non-aux: render radical text glyph
      slot.appendChild(document.createTextNode(radical));
      slot.style.setProperty(
        GLYPH_OFFSET_PROPERTY,
        `${measureGlyphOffsetEm(slot, radical).toFixed(3)}em`,
      );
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
 * Colour the components of the 單字 quest glyph
 * @param {(slot: number|null) => string} colorOfSlot slot: the code key a component belongs to
 */
export function applyQuestGlyphColors(colorOfSlot) {
  if (!questGlyph.svg) return;
  questGlyph.svg.innerHTML = renderLabelledGlyph(
    questGlyph.glyph,
    questGlyph.label,
    colorOfSlot,
    "quest-glyph"
  );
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
    !codeMask.isRadicalMode,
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
    // A radical typed right takes the colour of its component in the glyph
    const keyColor = codeMask.keyColors && revealed.has(codeIndex)
      ? codeMask.keyColors[codeIndex % codeMask.keyColors.length]
      : "";
    el.style.color = keyColor;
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

  if (codeMask.isCodeHidden || codeMask.keyColors) renderCodeLabels();
}
