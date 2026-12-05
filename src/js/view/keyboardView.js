// Keyboard view: caches DOM and applies labels/states. No business logic.

import { BACKSPACE_KEY, CLASSES, SELECTORS, TIMINGS } from "../constants.js";

let dom = null;
let originalLabels = null;
let listenersBound = false;
let tapListenerBound = false;
const pressedKeys = {};

function ensureDomCache() {
  if (dom) return dom;
  const keyboardEl = document.querySelector(SELECTORS.keyboardMap);
  const keyNodes = keyboardEl
    ? keyboardEl.querySelectorAll('span[id^="key-"]')
    : [];
  const keyByAlpha = {};
  for (let i = 0; i < keyNodes.length; i++) {
    const node = keyNodes[i];
    const alpha = (node.id || "").slice(4);
    keyByAlpha[alpha] = node;
  }
  dom = { keyboardEl: keyboardEl, keyByAlpha: keyByAlpha };
  if (!originalLabels) {
    originalLabels = {};
    for (const a in keyByAlpha) {
      if (!Object.hasOwn(keyByAlpha, a)) {
        continue;
      }
      originalLabels[a] = keyByAlpha[a].textContent;
    }
  }
  return dom;
}

export function renderKeyboardLabels(args) {
  ensureDomCache();
  const isEnglishLayout = !!(args && args.isEnglishLayout);
  const labels = (args && args.originalLabels) || originalLabels || {};
  for (const alpha in dom.keyByAlpha) {
    if (!Object.hasOwn(dom.keyByAlpha, alpha)) continue;
    const node = dom.keyByAlpha[alpha];
    const label = isEnglishLayout ? alpha.toUpperCase() : labels[alpha];
    if (typeof label === "string") node.textContent = label;
  }
  const toggleLayoutBtn = document.querySelector(SELECTORS.toggleLayout);
  if (toggleLayoutBtn) {
    toggleLayoutBtn.textContent = isEnglishLayout ? "倉頡鍵盤" : "英文鍵盤";
    toggleLayoutBtn.setAttribute("aria-pressed", String(isEnglishLayout));
  }
}

export function applyKeyStates(args) {
  ensureDomCache();
  const hintKey = args && args.hintKey;
  const disabledKeys = (args && args.disabledKeys) || {};

  for (const alpha in dom.keyByAlpha) {
    if (!Object.hasOwn(dom.keyByAlpha, alpha)) continue;
    const node = dom.keyByAlpha[alpha];
    node.classList.remove(CLASSES.hint, CLASSES.disabled);
    if (disabledKeys[alpha]) node.classList.add(CLASSES.disabled);
  }

  if (hintKey && dom.keyByAlpha[hintKey])
    dom.keyByAlpha[hintKey].classList.add(CLASSES.hint);
}

/**
 * Mark the key whose 輔助字形 are being reviewed; null clears the mark.
 * @param {string|null} selectedKey
 */
export function applySelectedKey(selectedKey) {
  ensureDomCache();
  for (const alpha in dom.keyByAlpha) {
    if (!Object.hasOwn(dom.keyByAlpha, alpha)) continue;
    const node = dom.keyByAlpha[alpha];
    const isSelected = alpha === selectedKey;
    node.classList.toggle(CLASSES.selected, isSelected);
    if (isSelected) node.setAttribute("aria-current", "true");
    else node.removeAttribute("aria-current");
  }
}

function alphaFromEvent(event) {
  if (!event || !event.key) return null;
  const keyName = event.key.toLowerCase();
  // limit to a-z
  if (keyName.length === 1 && keyName >= "a" && keyName <= "z") return keyName;
  return null;
}

function clearAllPressed() {
  ensureDomCache();
  for (const alpha in pressedKeys) {
    if (!Object.hasOwn(pressedKeys, alpha)) continue;
    if (pressedKeys[alpha] && dom.keyByAlpha[alpha])
      dom.keyByAlpha[alpha].classList.remove(CLASSES.press);
    pressedKeys[alpha] = false;
  }
}

/**
 * Calls onKeyTap with a letter (a..z) or BACKSPACE_KEY when an on-screen key
 * is tapped or clicked, and flashes the key as pressed.
 * @param {(key: string) => void} onKeyTap
 */
export function bindKeyTapHandler(onKeyTap) {
  ensureDomCache();
  if (tapListenerBound || !dom.keyboardEl) return;
  tapListenerBound = true;
  const backspaceNode = dom.keyboardEl.querySelector(SELECTORS.backspaceKey);
  dom.keyboardEl.addEventListener("click", function (event) {
    const node = event.target.closest("span");
    if (!node || !dom.keyboardEl.contains(node)) return;
    let key = null;
    if (node === backspaceNode) key = BACKSPACE_KEY;
    else if (node.id.startsWith("key-")) key = node.id.slice(4);
    if (!key) return;
    flashPressed(node);
    onKeyTap(key);
  });
}

function flashPressed(node) {
  node.classList.add(CLASSES.press);
  setTimeout(function () {
    node.classList.remove(CLASSES.press);
  }, TIMINGS.pressMs);
}

export function bindKeyHoldHandlers() {
  if (listenersBound) return;
  ensureDomCache();

  document.addEventListener(
    "keydown",
    function (event) {
      const alpha = alphaFromEvent(event);
      if (!alpha) return;
      if (pressedKeys[alpha]) return; // already pressed (handle auto-repeat)
      pressedKeys[alpha] = true;
      const node = dom.keyByAlpha[alpha];
      if (node) node.classList.add(CLASSES.press);
    },
    true
  );

  document.addEventListener(
    "keyup",
    function (event) {
      const alpha = alphaFromEvent(event);
      if (!alpha) return;
      if (!pressedKeys[alpha]) return;
      pressedKeys[alpha] = false;
      const node = dom.keyByAlpha[alpha];
      if (node) node.classList.remove(CLASSES.press);
    },
    true
  );

  // Prevent stuck keys when window loses focus or tab hidden
  window.addEventListener("blur", clearAllPressed);
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) clearAllPressed();
  });

  listenersBound = true;
}

export function getOriginalLabels() {
  ensureDomCache();
  return Object.assign({}, originalLabels || {});
}
