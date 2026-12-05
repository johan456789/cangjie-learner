// 查字形 while the 輔助字形 data is still loading. A file of its own, so the
// app module starts with nothing loaded.
import { describe, it, expect, vi } from "vitest";
const suite = typeof document === "undefined" ? describe.skip : describe;
import {
  SELECTORS,
  AUX_JSON_PATH,
  AUX_REVIEW_TEXT,
} from "../../src/js/constants.js";

function buildFixture() {
  const keySpans = Array.from({ length: 26 }, (_, i) => {
    const alpha = String.fromCharCode(97 + i);
    return `<span id="key-${alpha}">原${alpha}</span>`;
  }).join("");
  document.body.innerHTML = `
    <div id="questAlphabet"><span></span><span></span><span></span><span></span><span></span><span></span></div>
    <section id="auxPanel"><div class="fuzhu-strip"></div><div class="explanation"></div><div class="similar-forms"></div></section>
    <section id="auxReview" hidden><h2 id="auxReviewTitle"></h2><div class="aux-review-body"></div></section>
    <textarea id="inputBar"></textarea>
    <div id="menu">
      <select id="modeSelect"><option value="char">單字</option><option value="aux">輔助字形</option></select>
      <select id="categorySelect" disabled><option value="all">全部</option></select>
      <button id="toggleReviewBtn" type="button">查字形</button>
    </div>
    <div id="keyboardMap"><div>${keySpans}<span id="backspaceKey">⌫</span></div></div>
    <pre id="character">日a\n月b</pre>
  `;
}

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await nextTick();
  }
  throw new Error("waitFor timeout");
}

suite("查字形 while 輔助字形 data loads", () => {
  it("shares one load across key presses and retries after a failure", async () => {
    buildFixture();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) =>
      setTimeout(cb, 0)
    );
    const auxJson = {
      C: {
        cangjie_char: "金",
        rows: [{ shuo_ming: "note", fuzhu_zixing: [{ file: "c.svg", zili: [] }] }],
      },
    };
    const pendingAuxLoads = [];
    globalThis.fetch = vi.fn((url) => {
      if (String(url) !== AUX_JSON_PATH)
        return Promise.resolve({ ok: false, json: async () => [] });
      return new Promise((resolve, reject) =>
        pendingAuxLoads.push({ resolve, reject })
      );
    });
    const auxFetchCount = () =>
      globalThis.fetch.mock.calls.filter(([url]) => String(url) === AUX_JSON_PATH)
        .length;

    await import("../../src/js/index.js");
    await nextTick();
    const input = document.querySelector(SELECTORS.inputBar);
    const body = document.querySelector(SELECTORS.auxReviewBody);
    const title = document.querySelector(SELECTORS.auxReviewTitle);
    const pressKey = (key) => {
      input.value = key;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // Opening (on 日 A) and then pressing B start just one load
    document.querySelector(SELECTORS.toggleReviewBtn).click();
    pressKey("b");
    await nextTick();
    expect(body.textContent).toBe(AUX_REVIEW_TEXT.loading);
    expect(auxFetchCount()).toBe(1);

    // It fails: the key now selected (B) shows the failure
    pendingAuxLoads[0].reject(new Error("offline"));
    await waitFor(() => body.textContent === AUX_REVIEW_TEXT.loadFailed);

    // The next key retries, and the table follows once it loads
    pressKey("c");
    await nextTick();
    expect(auxFetchCount()).toBe(2);
    pendingAuxLoads[1].resolve({ ok: true, json: async () => auxJson });
    await waitFor(() => body.querySelector("table"));
    expect(title.textContent).toContain("金 C");
  });
});
