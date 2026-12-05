import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
const suite = typeof document === "undefined" ? describe.skip : describe;
import {
  CLASSES,
  SELECTORS,
  TIMINGS,
  AUX_JSON_PATH,
  SIMILAR_FORMS_JSON_PATH,
  STORAGE_KEYS,
} from "../../src/js/constants.js";

function buildFullFixture() {
  const keySpans = Array.from({ length: 26 }, (_, i) => {
    const alpha = String.fromCharCode(97 + i);
    const label = `原${alpha}`;
    return `<span id="key-${alpha}">${label}</span>`;
  }).join("");

  const container = document.createElement("div");
  container.innerHTML = `
    <div id="questAlphabet">
      <span></span>
      <span></span><span></span><span></span><span></span><span></span>
    </div>
    <section id="auxPanel" aria-live="polite">
      <div class="fuzhu-strip" aria-hidden="true"></div>
      <div class="explanation" aria-hidden="true"></div>
      <div class="similar-forms" aria-hidden="true"></div>
    </section>
    <section id="auxReview" hidden>
      <h2 id="auxReviewTitle"></h2>
      <div class="aux-review-body"></div>
    </section>
    <textarea id="inputBar" inputmode="none"></textarea>
    <div id="menu">
      <label for="modeSelect">模式：</label>
      <select id="modeSelect">
        <option value="char">單字</option>
        <option value="radical">字根</option>
        <option value="aux">輔助字形</option>
      </select>
      <label for="categorySelect">字根類別：</label>
      <select id="categorySelect" disabled>
        <option value="all">全部</option>
        <option value="philosophy">哲理類</option>
        <option value="stroke">筆畫類</option>
        <option value="human">人體類</option>
        <option value="shape">字形類</option>
      </select>
      <button id="toggleCodeBtn" type="button" aria-pressed="false">隱藏字碼</button>
      <button id="toggleVisibilityBtn">隱藏鍵盤</button>
      <button id="toggleLayout">英文鍵盤</button>
      <button id="toggleReviewBtn" type="button" aria-pressed="false">查字形</button>
    </div>
    <div id="keyboardMap"><div>${keySpans}<span id="backspaceKey">⌫</span></div></div>
    <pre id="character">日a\n月b\n金c\n木d\n水e\n火f\n土g</pre>
  `;
  document.body.appendChild(container);
}

function focusInput() {
  const input = document.querySelector(SELECTORS.inputBar);
  input.focus();
  return input;
}

async function nextTick() {
  await new Promise((r) => setTimeout(r, 0));
}

async function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (predicate()) return;
    } catch {}
    await nextTick();
  }
  throw new Error("waitFor timeout");
}

suite("Integration Flows (User Scenarios)", () => {
  beforeAll(() => {
    buildFullFixture();
  });
  beforeEach(async () => {
    // Reset inputs and classes minimally
    const input = document.querySelector(SELECTORS.inputBar);
    if (input) input.value = "";
    // Force rAF to schedule via setTimeout for test determinism
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      return setTimeout(cb, 0);
    });
    // Import app entry once per test fresh by clearing module cache
    // but in Vitest browser environment, dynamic import should reuse; calling index.js is idempotent
    await import("../../src/js/index.js");
    await nextTick();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Sanity: Layout Toggle", async () => {
    const toggle = document.querySelector(SELECTORS.toggleLayout);
    toggle.click();
    // Keys should be A..Z
    for (let i = 0; i < 26; i++) {
      const alpha = String.fromCharCode(97 + i);
      expect(document.querySelector(`#key-${alpha}`).textContent).toBe(
        alpha.toUpperCase()
      );
    }
    expect(toggle.textContent).toBe("倉頡鍵盤");
    // flip back
    toggle.click();
    expect(document.querySelector("#key-a").textContent).toBe("原a");
  });

  it("Sanity: Mode Switch enables category", async () => {
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    const categorySelect = document.querySelector(SELECTORS.categorySelect);
    modeSelect.value = "radical";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    expect(categorySelect.disabled).toBe(false);
    // Default selection is 'all' which includes all letters but 'z'
    expect(
      document.querySelector("#key-z").classList.contains(CLASSES.disabled)
    ).toBe(true);
    expect(
      document.querySelector("#key-a").classList.contains(CLASSES.disabled)
    ).toBe(false);
  });

  it("Sanity: Category Selection updates radical pool", async () => {
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    const categorySelect = document.querySelector(SELECTORS.categorySelect);
    modeSelect.value = "radical";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    categorySelect.value = "shape"; // has letters s,t,u,v,w,y
    categorySelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    const allowed = new Set(["s", "t", "u", "v", "w", "y"]);
    await waitFor(() =>
      document.querySelector("#key-a").classList.contains(CLASSES.disabled)
    );
    for (let i = 0; i < 26; i++) {
      const a = String.fromCharCode(97 + i);
      const node = document.querySelector(`#key-${a}`);
      const disabled = node.classList.contains(CLASSES.disabled);
      expect(disabled).toBe(!allowed.has(a));
    }
  });

  it("Sanity: Typing Input in 單字 mode", async () => {
    // Ensure mode is char
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    modeSelect.value = "char";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();

    // Overflow typing: type more keys than the code has; no slot is left for
    // the cursor. Use z, which no fixture code contains: a key that is the
    // whole code (e.g. a for 日a) would complete the quest and start a new one
    const quest = document.querySelector(SELECTORS.questAlphabet);
    const slots = quest.children;
    const input = focusInput();
    input.value = "zzzzzzzzzz";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    // Ensure no slot has cursor when overflowed
    let anyCursor = false;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].classList.contains(CLASSES.cursor)) anyCursor = true;
    }
    expect(anyCursor).toBe(false);
  });

  it("Typing Input accepts uppercase letters and z", async () => {
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    modeSelect.value = "char";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();

    // No fixture character's code contains z, so the input stays (wrong, not complete)
    const input = focusInput();
    input.value = "Z";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(input.value).toBe("z");

    // Non-letters still clear the input
    input.value = "z1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(input.value).toBe("");
  });

  it("Tapping on-screen keys types into the input, including backspace", async () => {
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    modeSelect.value = "char";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();

    const input = focusInput();
    input.value = "";
    // No fixture character's code contains z or x, so nothing completes
    document.querySelector("#key-z").click();
    document.querySelector("#key-x").click();
    await nextTick();
    expect(input.value).toBe("zx");
    expect(document.querySelector("#key-x").classList.contains(CLASSES.press)).toBe(true);

    document.querySelector(SELECTORS.backspaceKey).click();
    await nextTick();
    expect(input.value).toBe("z");
  });

  it("Sanity: Keyboard Hints", async () => {
    // Char mode
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    modeSelect.value = "char";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    // Check that some key is hinted
    const input = focusInput();
    input.value = ""; // partial (empty) should hint next expected
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => {
      for (let i = 0; i < 26; i++) {
        const a = String.fromCharCode(97 + i);
        const node = document.querySelector(`#key-${a}`);
        if (node && node.classList.contains(CLASSES.hint)) return true;
      }
      return false;
    });

    // Radical mode wrong input shows radical hint and flags radicalWrong
    modeSelect.value = "radical";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    // constrain category to philosophy (letters a..g)
    const categorySelect = document.querySelector(SELECTORS.categorySelect);
    categorySelect.value = "philosophy";
    categorySelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    const quest2 = document.querySelector(SELECTORS.questAlphabet);
    const radicalSlot = quest2.children[0];
    input.value = "h"; // wrong for philosophy category
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(radicalSlot.classList.contains(CLASSES.radicalWrong)).toBe(true);
  });

  it("Hide code: masks the code and keyboard hint in 單字 mode only", async () => {
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    const toggleCode = document.querySelector(SELECTORS.toggleCodeBtn);
    modeSelect.value = "char";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    expect(toggleCode.disabled).toBe(false);

    const slots = document.querySelector(SELECTORS.questAlphabet).children;
    const isAnyKeyHinted = () =>
      document.querySelector(`#keyboardMap .${CLASSES.hint}`) !== null;
    await waitFor(isAnyKeyHinted);
    // Every fixture character has a one-key code, e.g. 日a
    const label = slots[1].textContent;
    expect(label).toMatch(/^原[a-g]$/);

    toggleCode.click();
    await waitFor(() => !isAnyKeyHinted());
    expect(toggleCode.textContent).toBe("顯示字碼");
    expect(toggleCode.getAttribute("aria-pressed")).toBe("true");
    expect(slots[1].textContent).toBe("");
    expect(slots[2].textContent).toBe("");

    // A wrong key past the end of the one-key code must not show the length
    const input = focusInput();
    input.value = "zz".replace(/z/g, label === "原a" ? "b" : "a");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => slots[2].classList.contains(CLASSES.wrong));
    const typedLabel = label === "原a" ? "原b" : "原a";
    expect(slots[1].textContent).toBe(typedLabel);
    expect(slots[2].textContent).toBe(typedLabel);
    expect(slots[3].textContent).toBe("");
    expect(slots[3].classList.contains(CLASSES.cursor)).toBe(true);
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(window.localStorage.getItem(STORAGE_KEYS.isCodeHidden)).toBe("true");

    // Radical mode has no code to hide
    modeSelect.value = "radical";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    expect(toggleCode.disabled).toBe(true);

    modeSelect.value = "char";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    expect(toggleCode.disabled).toBe(false);
    expect(slots[1].textContent).toBe("");

    toggleCode.click();
    await waitFor(isAnyKeyHinted);
    expect(toggleCode.textContent).toBe("隱藏字碼");
    expect(slots[1].textContent).toMatch(/^原[a-g]$/);
  });

  it("Sanity: Aux Mode Panel", async () => {
    // Mock fetch for aux JSON
    const mockJson = {
      A: {
        cangjie_char: "日",
        rows: [
          {
            shuo_ming: "Example [[File:a.svg|22px]] <ref>drop</ref>",
            fuzhu_zixing: [
              { file: "a.svg", zili: [{ file: "a1.svg" }] },
              { file: "a2.svg", zili: [{ file: "a21.svg" }] },
            ],
          },
        ],
      },
    };
    const image = (file) => ({ type: "image", file });
    const mockSimilarForms = [
      {
        forms: [
          { shape: image("a.svg"), code: "a", shuo_ming: "note a" },
          { shape: image("a2.svg"), code: "a", shuo_ming: "note a2" },
          { shape: image("b.svg"), code: "b", shuo_ming: "note b" },
        ],
      },
    ];
    const jsonByPath = {
      [AUX_JSON_PATH]: mockJson,
      [SIMILAR_FORMS_JSON_PATH]: mockSimilarForms,
    };
    globalThis.fetch = vi.fn(async (url) => {
      expect(Object.keys(jsonByPath)).toContain(String(url));
      return {
        json: async () => jsonByPath[String(url)],
      };
    });

    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    const categorySelect = document.querySelector(SELECTORS.categorySelect);
    modeSelect.value = "aux";
    categorySelect.value = "philosophy";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();

    // Panel is shown but details hidden initially
    const panel = document.querySelector(SELECTORS.auxPanel);
    expect(panel.style.display).toBe("block");
    const strip = panel.querySelector(".fuzhu-strip");
    const explanation = panel.querySelector(".explanation");
    expect(strip.getAttribute("aria-hidden")).toBe("true");
    expect(explanation.getAttribute("aria-hidden")).toBe("true");
    const similarForms = panel.querySelector(SELECTORS.auxSimilarForms);
    expect(similarForms.getAttribute("aria-hidden")).toBe("true");

    // A wrong key that is not a look-alike shows details but no 相近字形辨析
    const input = focusInput();
    input.value = "c";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => strip.getAttribute("aria-hidden") === "false");
    expect(explanation.getAttribute("aria-hidden")).toBe("false");
    expect(similarForms.getAttribute("aria-hidden")).toBe("true");

    // The key of a look-alike form ('b') shows both shapes with their notes
    input.value = "b";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => similarForms.getAttribute("aria-hidden") === "false");
    const rows = similarForms.querySelectorAll(`.${CLASSES.similarForm}`);
    expect(rows.length).toBe(2);
    expect(rows[0].classList.contains(CLASSES.similarFormTarget)).toBe(true);
    expect(rows[0].textContent).toContain("原a");
    expect(rows[1].querySelector("img").getAttribute("src")).toMatch(/b\.svg$/);
    expect(rows[1].textContent).toContain("原b");
    expect(rows[1].textContent).toContain("note b");

    // The correct key moves on and clears the comparison
    input.value = "a";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => similarForms.getAttribute("aria-hidden") === "true");
    expect(similarForms.children.length).toBe(0);
  });

  it("查字形: keys pick which key's 輔助字形 table is shown", async () => {
    const mockJson = {
      A: {
        cangjie_char: "日",
        rows: [
          {
            shuo_ming: "Example [[File:a.svg|22px]] <ref>drop</ref>",
            fuzhu_zixing: [
              { file: "a.svg", zili: [{ file: "a1.svg" }] },
              { file: "a2.svg", zili: [{ file: "a21.svg" }] },
            ],
          },
        ],
      },
    };
    const jsonByPath = {
      [AUX_JSON_PATH]: mockJson,
      [SIMILAR_FORMS_JSON_PATH]: [],
    };
    globalThis.fetch = vi.fn(async (url) => ({
      ok: String(url) in jsonByPath,
      json: async () => jsonByPath[String(url)],
    }));

    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    modeSelect.value = "char";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    // Half-typed and wrong: no fixture code contains z
    const input = focusInput();
    input.value = "zm";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();

    const toggle = document.querySelector(SELECTORS.toggleReviewBtn);
    const review = document.querySelector(SELECTORS.auxReview);
    const title = review.querySelector(SELECTORS.auxReviewTitle);
    const body = review.querySelector(SELECTORS.auxReviewBody);
    const quest = document.querySelector(SELECTORS.questAlphabet);
    toggle.click();
    expect(review.hidden).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    // The quest is muted to show practice is on pause
    expect(quest.classList.contains(CLASSES.paused)).toBe(true);
    // The half-typed code is set aside while reviewing
    expect(input.value).toBe("");
    // It opens on the last key typed for the quest
    await waitFor(() => title.textContent.includes("原m M"));
    expect(body.textContent).toContain("沒有輔助字形");
    expect(
      document.querySelector("#key-m").classList.contains(CLASSES.selected)
    ).toBe(true);

    // A physical key press selects that key instead of answering the quest
    input.value = "a";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => body.querySelector("table"));
    expect(input.value).toBe("");
    expect(title.textContent).toContain("日 A");
    expect(
      document.querySelector("#key-a").classList.contains(CLASSES.selected)
    ).toBe(true);

    const cells = body.querySelectorAll("tbody td");
    expect(cells.length).toBe(3);
    expect(cells[0].querySelectorAll("img").length).toBe(2);
    expect(cells[1].querySelectorAll("img").length).toBe(2);
    expect(cells[2].textContent).toContain("Example");
    expect(cells[2].textContent).not.toContain("drop");

    input.value = "x";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => !body.querySelector("table"));
    expect(title.textContent).toContain("原x X");
    expect(body.textContent).toContain("沒有輔助字形");
    expect(
      document.querySelector("#key-x").classList.contains(CLASSES.selected)
    ).toBe(true);
    expect(
      document.querySelector("#key-a").classList.contains(CLASSES.selected)
    ).toBe(false);

    // Tapping an on-screen key selects it too
    document.querySelector("#key-a").click();
    await waitFor(() => body.querySelector("table"));
    expect(title.textContent).toContain("日 A");

    // Esc goes back to practice with the half-typed code restored
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(review.hidden).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(quest.classList.contains(CLASSES.paused)).toBe(false);
    expect(input.value).toBe("zm");
    expect(
      document.querySelector("#key-a").classList.contains(CLASSES.selected)
    ).toBe(false);
  });

  it("查字形: every key is selectable while reviewing, then dimming returns", async () => {
    const modeSelect = document.querySelector(SELECTORS.modeSelect);
    const categorySelect = document.querySelector(SELECTORS.categorySelect);
    modeSelect.value = "radical";
    categorySelect.value = "shape";
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    const keyA = document.querySelector("#key-a");
    await waitFor(() => keyA.classList.contains(CLASSES.disabled));

    const toggle = document.querySelector(SELECTORS.toggleReviewBtn);
    toggle.click();
    await waitFor(() => !keyA.classList.contains(CLASSES.disabled));
    // A category change while reviewing must not dim keys again
    categorySelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    await nextTick();
    expect(keyA.classList.contains(CLASSES.disabled)).toBe(false);
    expect(
      document.querySelectorAll(`#keyboardMap .${CLASSES.hint}`).length
    ).toBe(0);

    toggle.click();
    await waitFor(() => keyA.classList.contains(CLASSES.disabled));
    expect(document.querySelector(SELECTORS.auxReview).hidden).toBe(true);
  });

  it("Clicking the on-screen keyboard keeps the input focused", async () => {
    const input = focusInput();
    const keyboardEl = document.querySelector(SELECTORS.keyboardMap);
    const mouseDownEvent = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    document.querySelector("#key-a").dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, TIMINGS.overlayDelayMs + 50));
    expect(document.activeElement).toBe(input);
    expect(keyboardEl.classList.contains(CLASSES.noFocus)).toBe(false);
  });
});
