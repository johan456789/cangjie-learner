import { describe, it, expect, beforeAll, beforeEach } from "vitest";
const suite = typeof document === "undefined" ? describe.skip : describe;
import { AUX_BASE_PATH, CLASSES, SELECTORS } from "../../src/js/constants.js";
import {
  renderQuestCharacter,
  applyQuestIndicators,
  setCodeHidden,
} from "../../src/js/view/questBarView.js";

function buildQuestFixture(slotCount = 6) {
  const slots = Array.from({ length: slotCount }, () => `<span></span>`).join(
    ""
  );
  const container = document.createElement("div");
  container.innerHTML = `<div id="questAlphabet">${slots}</div>`;
  document.body.appendChild(container);
}

function resetQuestView() {
  const container = document.querySelector(SELECTORS.questAlphabet);
  if (!container) return;
  const slots = container.children;
  if (slots[0]) {
    slots[0].textContent = "";
    slots[0].classList.remove(CLASSES.radicalWrong);
  }
  for (let i = 1; i < slots.length; i++) {
    slots[i].textContent = "";
    slots[i].classList.remove(CLASSES.right, CLASSES.wrong, CLASSES.cursor);
  }
}

suite("questBarView", () => {
  beforeAll(() => {
    buildQuestFixture(6); // 1 radical + 5 code slots
  });
  beforeEach(() => {
    resetQuestView();
    setCodeHidden(false);
  });

  it("renderQuestCharacter non-aux renders radical and clears indicators", () => {
    const radical = "日";
    const mappedLabels = ["a", "b", "c", "d", "e"];
    renderQuestCharacter({ radical, mappedLabels, isRadicalMode: false });

    const container = document.querySelector(SELECTORS.questAlphabet);
    const slots = container.children;

    // slot[0] has radical text node and no radicalWrong class
    expect(slots[0].textContent).toBe(radical);
    expect(slots[0].classList.contains(CLASSES.radicalWrong)).toBe(false);

    // label slots filled for non-radical mode
    for (let i = 1; i < slots.length; i++) {
      expect(slots[i].textContent).toBe(mappedLabels[i - 1] || "");
      expect(slots[i].classList.contains(CLASSES.right)).toBe(false);
      expect(slots[i].classList.contains(CLASSES.wrong)).toBe(false);
      expect(slots[i].classList.contains(CLASSES.cursor)).toBe(false);
    }
  });

  it("renderQuestCharacter keeps all 單字 code slots, hides radical mode's and marks the bar ready", () => {
    renderQuestCharacter({
      radical: "蕭",
      mappedLabels: ["廿", "中", "難"],
      isRadicalMode: false,
    });

    const container = document.querySelector(SELECTORS.questAlphabet);
    const slots = container.children;
    expect(container.classList.contains(CLASSES.ready)).toBe(true);
    // Unused slots stay (blank) so 隱藏字碼 cannot shift the layout
    for (let i = 1; i < slots.length; i++) expect(slots[i].hidden).toBe(false);
    expect(slots[4].textContent).toBe("");

    // Radical mode shows no code at all
    renderQuestCharacter({ radical: "日", mappedLabels: ["日"], isRadicalMode: true });
    for (let i = 1; i < slots.length; i++) expect(slots[i].hidden).toBe(true);
  });

  it("renderQuestCharacter aux mode renders image", () => {
    const file = "aux.svg";
    renderQuestCharacter({
      isAuxMode: true,
      auxZiliFile: file,
    });

    const first = document.querySelector(SELECTORS.questAlphabet).children[0];
    const img = first.querySelector("img");
    expect(img).toBeTruthy();
    // No SVG bundle loaded, so the image falls back to the individual file
    expect(img.getAttribute("src")).toBe(AUX_BASE_PATH + file);
    expect(img.getAttribute("alt")).toBe(file);
  });

  it("applyQuestIndicators diffs classes and updates cursor", () => {
    // Initial render
    const mappedLabels = ["a", "b", "c", "d", "e"];
    renderQuestCharacter({ radical: "日", mappedLabels, isRadicalMode: false });

    const container = document.querySelector(SELECTORS.questAlphabet);
    const slots = container.children;

    // First state: right=[0,1], wrong=[3], cursorIndex=3
    applyQuestIndicators({
      right: [0, 1],
      wrong: [3],
      cursorIndex: 3,
      radicalWrong: false,
    });
    expect(slots[1].classList.contains(CLASSES.right)).toBe(true);
    expect(slots[2].classList.contains(CLASSES.right)).toBe(true);
    expect(slots[4].classList.contains(CLASSES.wrong)).toBe(true);
    expect(slots[3].classList.contains(CLASSES.cursor)).toBe(true);

    // Second state: move cursor, switch wrong to index 2, drop right index 1
    applyQuestIndicators({
      right: [0],
      wrong: [2],
      cursorIndex: 2,
      radicalWrong: true,
    });

    // right index 1 should be removed, only index 0 remains
    expect(slots[1].classList.contains(CLASSES.right)).toBe(true); // code index 0
    expect(slots[2].classList.contains(CLASSES.right)).toBe(false); // code index 1 cleared
    expect(slots[3].classList.contains(CLASSES.wrong)).toBe(true); // code index 2

    // cursor moved from slot[3] to slot[2]
    expect(slots[3].classList.contains(CLASSES.cursor)).toBe(false);
    expect(slots[2].classList.contains(CLASSES.cursor)).toBe(true);

    // radicalWrong toggled
    expect(slots[0].classList.contains(CLASSES.radicalWrong)).toBe(true);
  });

  it("hidden code shows right keys, typed wrong keys and blanks", () => {
    const mappedLabels = ["竹", "手", "木"];
    renderQuestCharacter({
      radical: "笨",
      mappedLabels,
      isRadicalMode: false,
      isCodeHidden: true,
    });
    const container = document.querySelector(SELECTORS.questAlphabet);
    const slots = container.children;
    const texts = () => Array.from(slots, (el) => el.textContent).slice(1);
    expect(container.classList.contains(CLASSES.fixedCodeSlots)).toBe(true);

    // Nothing typed: all blank, only the cursor shows, whatever the code length
    applyQuestIndicators({ right: [], wrong: [], cursorIndex: 1 });
    expect(texts()).toEqual(["", "", "", "", ""]);
    expect(slots[1].classList.contains(CLASSES.cursor)).toBe(true);

    // First key right, second key wrong: the wrong slot shows what was typed
    applyQuestIndicators({
      right: [0],
      wrong: [1],
      cursorIndex: 3,
      typedLabels: ["竹", "難"],
    });
    expect(texts()).toEqual(["竹", "難", "", "", ""]);
    expect(slots[2].classList.contains(CLASSES.wrong)).toBe(true);

    // Wrong keys past the end of the code show up the same way
    applyQuestIndicators({
      right: [0],
      wrong: [1, 2, 3],
      cursorIndex: 5,
      typedLabels: ["竹", "難", "日", "日"],
    });
    expect(texts()).toEqual(["竹", "難", "日", "日", ""]);

    // Backspace past the right key masks it again
    applyQuestIndicators({ right: [], wrong: [], cursorIndex: 1 });
    expect(texts()).toEqual(["", "", "", "", ""]);
  });

  it("setCodeHidden toggles the mask in place and keeps it for new characters", () => {
    const mappedLabels = ["竹", "手", "木"];
    renderQuestCharacter({ radical: "笨", mappedLabels, isRadicalMode: false });
    const container = document.querySelector(SELECTORS.questAlphabet);
    const slots = container.children;
    applyQuestIndicators({ right: [0], wrong: [], cursorIndex: 2 });

    setCodeHidden(true);
    expect(slots[1].textContent).toBe("竹");
    expect(slots[2].textContent).toBe("");
    expect(slots[3].textContent).toBe("");

    renderQuestCharacter({
      radical: "日",
      mappedLabels: ["日"],
      isRadicalMode: false,
    });
    applyQuestIndicators({ right: [], wrong: [], cursorIndex: 1 });
    expect(slots[1].textContent).toBe("");

    setCodeHidden(false);
    expect(slots[1].textContent).toBe("日");
    // Shown code keeps the fixed slots too, so toggling does not shift layout
    expect(container.classList.contains(CLASSES.fixedCodeSlots)).toBe(true);
  });

  it("hidden code leaves radical mode slots empty", () => {
    renderQuestCharacter({
      radical: "日",
      mappedLabels: ["日"],
      isRadicalMode: true,
      isCodeHidden: true,
    });
    const slots = document.querySelector(SELECTORS.questAlphabet).children;
    expect(slots[1].textContent).toBe("");
    const container = document.querySelector(SELECTORS.questAlphabet);
    expect(container.classList.contains(CLASSES.fixedCodeSlots)).toBe(false);
  });
});
