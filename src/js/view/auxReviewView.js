// Aux review view: the 輔助字形 table (輔助字形 / 字例 / 說明) of one 倉頡字母,
// opened with 查字形 and switched by pressing or tapping a key

import { SELECTORS, CLASSES, AUX_REVIEW_TEXT } from "../constants.js";
import { auxSvgUrl } from "./auxSvgSource.js";
import { renderShuoMingWikitext } from "./auxiliaryView.js";

function findDom() {
  const section = document.querySelector(SELECTORS.auxReview);
  if (!section) return null;
  return {
    section: section,
    title: section.querySelector(SELECTORS.auxReviewTitle),
    body: section.querySelector(SELECTORS.auxReviewBody),
  };
}

function createSvgImage(file, label) {
  const img = document.createElement("img");
  img.src = auxSvgUrl(file);
  img.alt = label || file;
  if (label) img.title = label;
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  return img;
}

// Glyphs sit on an even grid, so wrapped lines line up under each other
function buildGlyphGrid(images) {
  const grid = document.createElement("div");
  grid.className = CLASSES.auxReviewGlyphs;
  grid.append(...images);
  return grid;
}

function buildTable(rows) {
  const table = document.createElement("table");
  const headRow = table.createTHead().insertRow();
  for (const column of AUX_REVIEW_TEXT.columns) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = column;
    headRow.appendChild(th);
  }
  const tbody = table.createTBody();
  for (const row of rows) {
    const fuzhus = row.fuzhu_zixing || [];
    const tr = tbody.insertRow();

    const shapes = tr.insertCell();
    shapes.className = CLASSES.auxReviewShapes;
    shapes.appendChild(
      buildGlyphGrid(fuzhus.map((fuzhu) => createSvgImage(fuzhu.file)))
    );

    const examples = tr.insertCell();
    examples.className = CLASSES.auxReviewExamples;
    examples.appendChild(
      buildGlyphGrid(
        fuzhus.flatMap((fuzhu) =>
          (fuzhu.zili || []).map((zili) => createSvgImage(zili.file, zili.label))
        )
      )
    );

    const note = tr.insertCell();
    note.className = CLASSES.auxReviewNote;
    renderShuoMingWikitext(note, row.shuo_ming, { showNotes: true });
  }
  return table;
}

function showMessage(body, text) {
  const message = document.createElement("p");
  message.className = CLASSES.auxReviewEmpty;
  message.textContent = text;
  body.replaceChildren(message);
}

/**
 * Show or hide the review section.
 * @param {boolean} isOpen
 */
export function setAuxReviewOpen(isOpen) {
  const dom = findDom();
  if (!dom) return;
  dom.section.hidden = !isOpen;
  // Mute the quest (and its 輔助字形 hints) to show practice is on pause
  for (const selector of [SELECTORS.questAlphabet, SELECTORS.auxPanel]) {
    const el = document.querySelector(selector);
    if (!el) continue;
    el.classList.toggle(CLASSES.paused, isOpen);
    if (isOpen) el.title = AUX_REVIEW_TEXT.pausedTitle;
    else el.removeAttribute("title");
  }
}

/**
 * Render the 輔助字形 table of one key.
 * @param {{letter:string, radicalChar:string, rows:Array}} args rows as in
 *   auxiliary_forms.json; empty for a key without auxiliary forms
 */
export function renderAuxReview({ letter, radicalChar, rows }) {
  const dom = findDom();
  if (!dom) return;
  if (dom.title) dom.title.textContent = AUX_REVIEW_TEXT.title(radicalChar, letter);
  if (!dom.body) return;
  if (!rows || rows.length === 0) {
    showMessage(dom.body, AUX_REVIEW_TEXT.noForms(radicalChar));
    return;
  }
  dom.body.replaceChildren(buildTable(rows));
}

/**
 * Show a status line (loading, load failure) in place of the table.
 * @param {string} text
 */
export function renderAuxReviewMessage(text) {
  const dom = findDom();
  if (dom?.body) showMessage(dom.body, text);
}
