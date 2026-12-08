// 輔助字形配對: for each key of an example character's Cangjie code, pick
// which 輔助字形 (cjrm-*.svg) that key stands for. Builds on the stroke
// segmentation in component_labels.json, which colours each key's strokes.
//
// Pairing format, keyed by SVG file (see aux_form_slots.json):
//   {
//     char: "明",
//     code: "ab",
//     slots: [
//       { form: "cjrm-a0.svg", source: "row" },   // row: the table lists the example under this form
//       { form: "cjrm-b0.svg", source: "match",   // match: drafted by shape matching
//         score: 0.93, alternatives: ["cjrm-b2.svg", "cjrm-b1.svg"] },
//     ],                                           // only: the letter has one form; user: picked here
//     isDone: false,
//     isDraft: true,                               // drafted by Claude, not yet reviewed
//     updatedAt: 1765000000000                     // ms; the newer of file/browser wins
//   }

import { parseGlyph, renderLabelledGlyph } from "../../src/js/view/glyphGeometry.js";

const PATHS = {
  auxForms: "../auxiliary_forms.json",
  labels: "../component_labels.json",
  pairings: "../aux_form_slots.json",
  svgDir: "../輔助字形/",
};
// ?storage=<name> keeps pairings apart from the real ones, e.g. for testing
const STORAGE_NAME = new URLSearchParams(location.search).get("storage");
const STORAGE_KEY = STORAGE_NAME ? `cjl.auxFormSlots.v1.${STORAGE_NAME}` : "cjl.auxFormSlots.v1";
// The segmentation tool's edits, which may be newer than component_labels.json
const SEGMENTATION_STORAGE_KEY = STORAGE_NAME
  ? `cjl.componentLabels.v1.${STORAGE_NAME}`
  : "cjl.componentLabels.v1";
const MAX_HISTORY = 200;
const SLOT_COLORS = ["#e5484d", "#3e63dd", "#30a46c", "#8e4ec6", "#f76b15"];
const UNASSIGNED_COLOR = "#d4d4cf";
const KEY_NAMES = {
  a: "日", b: "月", c: "金", d: "木", e: "水", f: "火", g: "土", h: "竹",
  i: "戈", j: "十", k: "大", l: "中", m: "一", n: "弓", o: "人", p: "心",
  q: "手", r: "口", s: "尸", t: "廿", u: "山", v: "女", w: "田", x: "難",
  y: "卜", z: "重",
};
const SOURCE_NAMES = {
  row: "表列",
  only: "唯一",
  match: "比對草稿",
  user: "手選",
};

const $ = (selector) => document.querySelector(selector);
const elements = {
  list: $("#list"),
  editor: $(".editor"),
  filter: $("#filter"),
  progress: $("#progress"),
  char: $("#char"),
  file: $("#file"),
  code: $("#code"),
  done: $("#done"),
  warning: $("#warning"),
  glyph: $("#glyph"),
  slotCards: $("#slot-cards"),
  switchTask: $("#switch-task"),
};

const app = {
  entries: [], // [{file, char, letter}]
  formsByLetter: {}, // letter → [form file] in table order
  rowsByLetter: {}, // letter → [{forms: [form file], note}], one per table row
  examplesByForm: {}, // form file → [{file, char}] listed under it in the table
  segmentations: {}, // component_labels.json
  fileLabels: {}, // aux_form_slots.json
  localLabels: {}, // edits kept in the browser
  glyphByFile: new Map(),
  currentIndex: 0,
  activeSlot: 0,
  historyByFile: new Map(), // file → {past: [label], future: [label]}
};

// ===== Data =====

const escapeHtml = (text) =>
  text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);

// [[Image:x.svg|22px]], or an external link [https://… label]
const INLINE_WIKITEXT = /\[\[(?:Image|File|圖像|文件):([^|\]]+)[^\]]*\]\]|\[(https?:\/\/[^\s\]]+)(?:\s+([^\]]+))?\]/gi;

function inlineHtml(wikitext) {
  // -{…}- only stops MediaWiki's script conversion; keep what is inside
  const text = wikitext.replace(/-\{([\s\S]*?)\}-/g, "$1");
  let html = "";
  let lastIndex = 0;
  for (const match of text.matchAll(INLINE_WIKITEXT)) {
    const [whole, image, url, label] = match;
    html += escapeHtml(text.slice(lastIndex, match.index));
    html += image
      ? `<img class="note-image" src="${PATHS.svgDir}${encodeURI(image.trim())}" alt="">`
      : `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label?.trim() || "來源")}</a>`;
    lastIndex = match.index + whole.length;
  }
  return html + escapeHtml(text.slice(lastIndex));
}

/** A 說明 as HTML; its <ref> footnotes fold into a <details> after the text */
function noteHtml(wikitext = "") {
  const text = wikitext.replace(/<ref[^>]*\/>/gi, "");
  const refPattern = /<ref[^>]*>([\s\S]*?)<\/ref>/gi;
  const notes = [...text.matchAll(refPattern)].map((match) => match[1].trim()).filter(Boolean);
  const main = inlineHtml(text.replace(refPattern, "").trim());
  if (notes.length === 0) return main;
  const paragraphs = notes.map((note) => `<p>${inlineHtml(note)}</p>`).join("");
  return `${main}<details class="note-details"><summary>註解</summary>${paragraphs}</details>`;
}

function readTable(auxForms) {
  const entries = [];
  const formsByLetter = {};
  const rowsByLetter = {};
  const examplesByForm = {};
  for (const [letterKey, key] of Object.entries(auxForms)) {
    const letter = letterKey.toLowerCase();
    formsByLetter[letter] ||= [];
    rowsByLetter[letter] ||= [];
    for (const row of key.rows || []) {
      const forms = (row.fuzhu_zixing || []).map((form) => form.file);
      rowsByLetter[letter].push({ forms, note: noteHtml(row.shuo_ming) });
      for (const form of row.fuzhu_zixing || []) {
        formsByLetter[letter].push(form.file);
        examplesByForm[form.file] = (form.zili || []).map((example) => ({
          file: example.file,
          char: example.label,
        }));
        for (const example of form.zili || []) {
          entries.push({ file: example.file, char: example.label, letter });
        }
      }
    }
  }
  return { entries, formsByLetter, rowsByLetter, examplesByForm };
}

function readLocalLabels() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

const isNewer = (label, other) => (label?.updatedAt || 0) >= (other?.updatedAt || 0);

/** Save one character's pairing, merging so another tab's newer edits survive */
function writeLocalLabels(file) {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    const files = file ? [file] : Object.keys(app.localLabels);
    for (const key of files) {
      if (isNewer(app.localLabels[key], stored[key])) stored[key] = app.localLabels[key];
    }
    app.localLabels = stored;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage unavailable: edits still live until the page closes; export to keep them
  }
}

/** Take the segmentation tool's stored edits wherever they are newer than the file */
function mergeStoredSegmentations(stored) {
  for (const [key, segmentation] of Object.entries(stored)) {
    if (!isNewer(app.segmentations[key], segmentation)) app.segmentations[key] = segmentation;
  }
}

function readStoredSegmentations() {
  try {
    return JSON.parse(localStorage.getItem(SEGMENTATION_STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

window.addEventListener("storage", (event) => {
  if (!event.newValue) return;
  if (event.key === SEGMENTATION_STORAGE_KEY) {
    // Edited in the segmentation tool in another tab: show it right away
    mergeStoredSegmentations(JSON.parse(event.newValue));
    render();
    return;
  }
  if (event.key !== STORAGE_KEY) return;
  const stored = JSON.parse(event.newValue);
  for (const [key, label] of Object.entries(stored)) {
    if (!isNewer(app.localLabels[key], label)) app.localLabels[key] = label;
  }
  render();
});

function labelOf(file) {
  const local = app.localLabels[file];
  const fromFile = app.fileLabels[file];
  if (local && fromFile && (fromFile.updatedAt || 0) > (local.updatedAt || 0)) return fromFile;
  return local || fromFile || null;
}

const currentEntry = () => app.entries[app.currentIndex];

function currentLabel() {
  const entry = currentEntry();
  const segmentation = app.segmentations[entry.file];
  const code = segmentation?.code || "";
  return (
    labelOf(entry.file) || {
      char: entry.char,
      code,
      slots: [...code].map(() => ({ form: null, source: "user" })),
      isDone: false,
    }
  );
}

function historyOf(file) {
  if (!app.historyByFile.has(file)) app.historyByFile.set(file, { past: [], future: [] });
  return app.historyByFile.get(file);
}

function writeCurrentLabel(label) {
  const file = currentEntry().file;
  app.localLabels[file] = { ...structuredClone(label), updatedAt: Date.now() };
  writeLocalLabels(file);
  render();
}

function updateLabel(change) {
  const before = currentLabel();
  const label = structuredClone(before);
  change(label);
  const history = historyOf(currentEntry().file);
  history.past.push(structuredClone(before));
  if (history.past.length > MAX_HISTORY) history.past.shift();
  history.future = [];
  writeCurrentLabel(label);
}

function undo() {
  const history = historyOf(currentEntry().file);
  if (!history.past.length) return;
  history.future.push(structuredClone(currentLabel()));
  writeCurrentLabel(history.past.pop());
}

function redo() {
  const history = historyOf(currentEntry().file);
  if (!history.future.length) return;
  history.past.push(structuredClone(currentLabel()));
  writeCurrentLabel(history.future.pop());
}

function labelStatus(label) {
  if (!label) return "none";
  if (label.isDone) return "done";
  if (label.isDraft) return "draft";
  return label.slots?.some((slot) => slot.form) ? "partial" : "none";
}

function mergedLabels() {
  const merged = {};
  for (const entry of app.entries) {
    const label = labelOf(entry.file);
    if (label) merged[entry.file] = label;
  }
  return merged;
}

// One entry per line keeps diffs readable
function formatLabels(labels) {
  const lines = Object.entries(labels).map(
    ([file, label]) => `  ${JSON.stringify(file)}: ${JSON.stringify(label)}`
  );
  return `{\n${lines.join(",\n")}\n}\n`;
}

async function loadGlyph(file) {
  if (!app.glyphByFile.has(file)) {
    const response = await fetch(PATHS.svgDir + file);
    app.glyphByFile.set(file, parseGlyph(await response.text()));
  }
  return app.glyphByFile.get(file);
}

// ===== Actions =====

function chooseForm(slot, form) {
  updateLabel((label) => {
    label.slots[slot] = { ...label.slots[slot], form, source: "user" };
  });
}

/** Step the active slot's choice through its candidates (↑ / ↓) */
function stepForm(direction) {
  const label = currentLabel();
  const letter = label.code[app.activeSlot];
  const forms = app.formsByLetter[letter] || [];
  if (!forms.length) return;
  const index = forms.indexOf(label.slots[app.activeSlot]?.form);
  const next = forms[(index + direction + forms.length) % forms.length];
  chooseForm(app.activeSlot, next);
}

function goTo(index) {
  app.currentIndex = (index + app.entries.length) % app.entries.length;
  app.activeSlot = 0;
  history.replaceState(null, "", `#${currentEntry().file}`);
  render();
  // A new character starts at its first slot, so start at the top too
  elements.editor.scrollTop = 0;
  elements.list.querySelector(".is-current")?.scrollIntoView({ block: "nearest" });
}

// ===== Rendering =====

const colorOfSlot = (slot) =>
  slot === null || slot === undefined ? UNASSIGNED_COLOR : SLOT_COLORS[slot] || UNASSIGNED_COLOR;

function renderList() {
  const filter = elements.filter.value;
  const byLetter = new Map();
  let doneCount = 0;
  let draftCount = 0;
  app.entries.forEach((entry, index) => {
    const status = labelStatus(labelOf(entry.file));
    if (status === "done") doneCount += 1;
    if (status === "draft") draftCount += 1;
    if (filter === "done" && status !== "done") return;
    if (filter === "todo" && status === "done") return;
    if (!byLetter.has(entry.letter)) byLetter.set(entry.letter, []);
    byLetter.get(entry.letter).push({ entry, index, status });
  });

  elements.list.replaceChildren(
    ...[...byLetter].map(([letter, items]) => {
      const section = document.createElement("section");
      const heading = document.createElement("h4");
      heading.textContent = `${letter.toUpperCase()} ${KEY_NAMES[letter] || ""}`;
      const chars = document.createElement("div");
      chars.className = "chars";
      for (const { entry, index, status } of items) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = entry.char;
        button.title = entry.file;
        button.classList.toggle("is-done", status === "done");
        button.classList.toggle("is-partial", status === "partial");
        button.classList.toggle("is-draft", status === "draft");
        button.classList.toggle("is-current", index === app.currentIndex);
        button.addEventListener("click", () => goTo(index));
        chars.append(button);
      }
      section.append(heading, chars);
      return section;
    })
  );
  elements.progress.textContent = `${doneCount} / ${app.entries.length} 完成・${draftCount} 待檢查草稿`;
}

function formThumbnail(form) {
  const image = document.createElement("img");
  image.src = PATHS.svgDir + form;
  image.alt = form;
  image.draggable = false;
  return image;
}

/** The chosen form's 說明 and the examples the table lists under it */
function renderExamples(form, rows, slot) {
  const panel = document.createElement("div");
  panel.className = "form-examples";
  panel.style.setProperty("--slot-color", SLOT_COLORS[slot]);
  const note = rows.find((row) => row.forms.includes(form))?.note || "";
  const heading = document.createElement("div");
  heading.className = "muted";
  heading.innerHTML = `字例${note ? `・${note}` : ""}`;
  const list = document.createElement("div");
  list.className = "example-list";
  for (const example of app.examplesByForm[form] || []) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "example";
    button.title = `${example.char} ${example.file}（點一下跳到這個字）`;
    button.classList.toggle("is-current", example.file === currentEntry().file);
    button.append(formThumbnail(example.file));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const index = app.entries.findIndex((entry) => entry.file === example.file);
      if (index >= 0) goTo(index);
    });
    list.append(button);
  }
  panel.append(heading, list);
  return panel;
}

function renderSlotCards(glyph, segmentation, label) {
  const cards = [...label.code].map((letter, slot) => {
    const choice = label.slots[slot] || {};
    const card = document.createElement("section");
    card.className = "slot-card";
    card.classList.toggle("is-active", slot === app.activeSlot);
    card.style.borderColor = SLOT_COLORS[slot];
    card.addEventListener("click", () => {
      if (app.activeSlot === slot) return;
      app.activeSlot = slot;
      render();
    });

    const header = document.createElement("header");
    const source = SOURCE_NAMES[choice.source] || "";
    header.innerHTML = `<span class="swatch" style="background:${SLOT_COLORS[slot]}"></span><b>${
      slot + 1
    } ${letter.toUpperCase()} ${KEY_NAMES[letter] || ""}</b> <span class="muted">${source}${
      choice.source === "match" && choice.score !== undefined ? `・${choice.score.toFixed(2)}` : ""
    }</span>`;

    // This key's strokes alone, as segmented in 部件分割
    const strokes = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    strokes.classList.add("slot-strokes");
    strokes.setAttribute("viewBox", glyph.viewBox);
    strokes.innerHTML = renderLabelledGlyph(
      glyph,
      segmentation,
      (other) => (other === slot ? SLOT_COLORS[slot] : "#ecece8"),
      `s${slot}`
    );

    const candidates = document.createElement("div");
    candidates.className = "candidates";
    const rows = app.rowsByLetter[letter] || [];
    if (!rows.length) {
      candidates.innerHTML = `<span class="muted">這個字母沒有輔助字形</span>`;
    }
    const alternatives = choice.alternatives || [];
    // One group per table row, as the rows share one 說明
    for (const row of rows) {
      const group = document.createElement("div");
      group.className = "candidate-row";
      for (const form of row.forms) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "candidate";
        button.title = form;
        button.setAttribute("aria-pressed", String(form === choice.form));
        button.style.setProperty("--slot-color", SLOT_COLORS[slot]);
        button.append(formThumbnail(form));
        const rank = alternatives.indexOf(form);
        if (rank >= 0 && form !== choice.form) {
          const badge = document.createElement("span");
          badge.className = "rank";
          badge.textContent = String(rank + 2);
          button.append(badge);
        }
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          app.activeSlot = slot;
          if (form !== choice.form) chooseForm(slot, form);
          else render();
        });
        group.append(button);
      }
      candidates.append(group);
    }
    if (choice.form) candidates.append(renderExamples(choice.form, rows, slot));

    const body = document.createElement("div");
    body.className = "slot-body";
    body.append(strokes, candidates);
    card.append(header, body);
    return card;
  });
  elements.slotCards.replaceChildren(...cards);
}

let renderToken = 0;

async function render() {
  const token = ++renderToken;
  renderList();
  const entry = currentEntry();
  const label = currentLabel();
  const segmentation = app.segmentations[entry.file] || {
    code: label.code,
    groups: {},
    regions: [],
  };
  elements.char.textContent = entry.char;
  elements.file.textContent = entry.file;
  elements.code.textContent = label.code.toUpperCase();
  elements.done.checked = Boolean(label.isDone);
  elements.switchTask.href = `index.html${location.search}#${entry.file}`;

  const warnings = [];
  if (!app.segmentations[entry.file]) warnings.push("部件分割還沒有這個字，筆畫不會上色。");
  else if (segmentation.code !== label.code) {
    warnings.push(
      `部件分割的倉頡碼是 ${segmentation.code.toUpperCase()}，跟這裡的 ${label.code.toUpperCase()} 不同。`
    );
  }
  elements.warning.hidden = !warnings.length;
  elements.warning.textContent = warnings.join(" ");

  const glyph = await loadGlyph(entry.file);
  if (token !== renderToken) return;
  elements.glyph.setAttribute("viewBox", glyph.viewBox);
  elements.glyph.innerHTML = renderLabelledGlyph(glyph, segmentation, colorOfSlot, "main");
  renderSlotCards(glyph, segmentation, label);
}

function download(text, filename) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

// ===== Events =====

function bindEvents() {
  elements.filter.addEventListener("change", renderList);
  $("#prev").addEventListener("click", () => goTo(app.currentIndex - 1));
  $("#next").addEventListener("click", () => goTo(app.currentIndex + 1));
  elements.done.addEventListener("change", () =>
    updateLabel((label) => (label.isDone = elements.done.checked))
  );

  document.addEventListener("keydown", (event) => {
    if (event.target.closest?.("input, select, textarea")) return;
    const key = event.key.toLowerCase();
    const isCommand = event.metaKey || event.ctrlKey;
    if (isCommand && key === "z") {
      if (event.shiftKey) redo();
      else undo();
    } else if (isCommand || event.altKey) return;
    else if (/^[1-5]$/.test(key)) {
      const slot = Number(key) - 1;
      if (slot >= currentLabel().code.length) return;
      app.activeSlot = slot;
      render();
    } else if (key === "arrowup") stepForm(-1);
    else if (key === "arrowdown") stepForm(1);
    else if (key === "d") updateLabel((label) => (label.isDone = !label.isDone));
    else if (key === "z" && event.shiftKey) redo();
    else if (key === "z") undo();
    else if (key === "arrowleft") goTo(app.currentIndex - 1);
    else if (key === "arrowright") goTo(app.currentIndex + 1);
    else return;
    event.preventDefault();
  });

  $("#export").addEventListener("click", () =>
    download(formatLabels(mergedLabels()), "aux_form_slots.json")
  );
  $("#copy").addEventListener("click", async () => {
    await navigator.clipboard.writeText(formatLabels(mergedLabels()));
    $("#copy").textContent = "已複製";
    setTimeout(() => ($("#copy").textContent = "複製 JSON"), 1200);
  });
  $("#import").addEventListener("change", async (event) => {
    const [file] = event.target.files;
    if (!file) return;
    // An import is a deliberate choice, so it wins over what is stored
    const now = Date.now();
    for (const [key, label] of Object.entries(JSON.parse(await file.text()))) {
      app.localLabels[key] = { ...label, updatedAt: now };
    }
    writeLocalLabels();
    event.target.value = "";
    render();
  });
  $("#discard").addEventListener("click", () => {
    if (!confirm("清除瀏覽器裡的所有配對修改？未匯出的修改會遺失。")) return;
    app.localLabels = {};
    app.historyByFile.clear();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage unavailable: nothing stored to clear
    }
    render();
  });
}

const fetchJson = (path, fallback) =>
  // no-store: these files change on disk while the tool is open
  fetch(path, { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : fallback))
    .catch(() => fallback);

async function init() {
  const [auxForms, segmentations, fileLabels] = await Promise.all([
    fetchJson(PATHS.auxForms, {}),
    fetchJson(PATHS.labels, {}),
    fetchJson(PATHS.pairings, {}),
  ]);
  const { entries, formsByLetter, rowsByLetter, examplesByForm } = readTable(auxForms);
  app.entries = entries;
  app.formsByLetter = formsByLetter;
  app.rowsByLetter = rowsByLetter;
  app.examplesByForm = examplesByForm;
  app.segmentations = segmentations;
  mergeStoredSegmentations(readStoredSegmentations());
  app.fileLabels = fileLabels;
  app.localLabels = readLocalLabels();
  bindEvents();
  const startFile = decodeURIComponent(location.hash.slice(1));
  const startIndex = app.entries.findIndex((entry) => entry.file === startFile);
  goTo(Math.max(startIndex, 0));
}

init();
