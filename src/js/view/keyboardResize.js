// Corner handle that scales the on-screen keyboard by dragging.
// The scale is stored as a CSS custom property and persisted in localStorage.

import { CLASSES, KEYBOARD_SCALE, STORAGE_KEYS } from "../constants.js";

function getStorage() {
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function clampScale(scale, maxScale = KEYBOARD_SCALE.max) {
  const upper = Math.max(KEYBOARD_SCALE.min, maxScale);
  return Math.min(upper, Math.max(KEYBOARD_SCALE.min, scale));
}

function readStoredScale() {
  try {
    const stored = Number.parseFloat(
      getStorage()?.getItem(STORAGE_KEYS.keyboardScale)
    );
    return Number.isFinite(stored) ? clampScale(stored) : KEYBOARD_SCALE.default;
  } catch {
    return KEYBOARD_SCALE.default;
  }
}

function storeScale(scale) {
  try {
    getStorage()?.setItem(STORAGE_KEYS.keyboardScale, String(scale));
  } catch {}
}

// Scale factor that moves the keyboard's corner toward the pointer.
// The keyboard is horizontally centered, so its right edge sits at
// centerX + width / 2; its top edge stays put. Projecting the desired
// size onto the starting size keeps the aspect ratio.
export function computeDragScale({ startRect, startScale, pointerX, pointerY }) {
  const centerX = startRect.left + startRect.width / 2;
  const desiredWidth = 2 * (pointerX - centerX);
  const desiredHeight = pointerY - startRect.top;
  const { width, height } = startRect;
  const ratio =
    (desiredWidth * width + desiredHeight * height) /
    (width * width + height * height);
  return startScale * ratio;
}

export function bindKeyboardResize(keyboardEl) {
  if (!keyboardEl || keyboardEl.querySelector(`.${CLASSES.resizeHandle}`))
    return;

  let currentScale = readStoredScale();
  const applyScale = (scale) => {
    currentScale = Math.round(scale * 100) / 100;
    keyboardEl.style.setProperty("--keyboard-scale", String(currentScale));
  };
  applyScale(currentScale);

  const handle = document.createElement("button");
  handle.type = "button";
  handle.tabIndex = -1;
  handle.className = CLASSES.resizeHandle;
  handle.title = "拖曳以調整鍵盤大小，雙擊還原";
  handle.setAttribute("aria-label", "調整鍵盤大小");
  keyboardEl.appendChild(handle);

  let drag = null;

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const startRect = keyboardEl.getBoundingClientRect();
    const available = keyboardEl.parentElement?.clientWidth ?? window.innerWidth;
    drag = {
      pointerId: event.pointerId,
      startRect,
      startScale: currentScale,
      maxScale: Math.min(
        KEYBOARD_SCALE.max,
        (currentScale * available) / startRect.width
      ),
    };
    handle.setPointerCapture(event.pointerId);
    keyboardEl.classList.add(CLASSES.resizing);
  });

  handle.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const scale = computeDragScale({
      startRect: drag.startRect,
      startScale: drag.startScale,
      pointerX: event.clientX,
      pointerY: event.clientY,
    });
    applyScale(clampScale(scale, drag.maxScale));
  });

  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    keyboardEl.classList.remove(CLASSES.resizing);
    storeScale(currentScale);
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);

  handle.addEventListener("dblclick", () => {
    applyScale(KEYBOARD_SCALE.default);
    storeScale(currentScale);
  });
}
