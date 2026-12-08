// 字例部件標註: label which strokes of each 輔助字形 example character map to
// which key of its Cangjie code.
//
// Label format, keyed by SVG file (see component_labels.json):
//   {
//     char: "明",
//     code: "ab",
//     groups: { "0": 1, "1": 0 },          // contour group index → code slot
//     regions: [{ slot, points: [[x, y], ...] }],  // clip polygons for contours
//                                          // that join strokes of several keys
//     parts: { 字首: [0], 次字身: [1] },    // optional, slot lists (future)
//     isDone: true,
//     isDraft: true,                       // drafted by Claude, not yet reviewed
//     updatedAt: 1765000000000             // ms; the newer of file/browser wins
//   }

import { parseGlyph, renderLabelledGlyph } from "../../src/js/view/glyphGeometry.js";

const PATHS = {
  auxForms: "../auxiliary_forms.json",
  labels: "../component_labels.json",
  svgDir: "../輔助字形/",
};
// ?storage=<name> keeps labels apart from the real ones, e.g. for testing
const STORAGE_KEY = (() => {
  const name = new URLSearchParams(location.search).get("storage");
  return name ? `cjl.componentLabels.v1.${name}` : "cjl.componentLabels.v1";
})();
const MAX_HISTORY = 200;
const SLOT_COLORS = ["#e5484d", "#3e63dd", "#30a46c", "#8e4ec6", "#f76b15"];
const UNASSIGNED_COLOR = "#b5b5b0";
const MAX_CODE_LENGTH = 5;
const MIN_BOX_SIZE = 2;
// How close (in screen pixels) a click must be to the first corner to close a polygon
const CLOSE_RADIUS_PX = 12;
// How close (in screen pixels) a click must be to a region corner to grab it
const VERTEX_REACH_PX = 10;
// How close (in screen pixels) to a box edge the pointer must be to drag it
const EDGE_REACH_PX = 6;
const MIN_REGION_POINTS = 3;
const DOUBLE_PRESS_MS = 400;
const KEY_NAMES = {
  a: "日", b: "月", c: "金", d: "木", e: "水", f: "火", g: "土", h: "竹",
  i: "戈", j: "十", k: "大", l: "中", m: "一", n: "弓", o: "人", p: "心",
  q: "手", r: "口", s: "尸", t: "廿", u: "山", v: "女", w: "田", x: "難",
  y: "卜", z: "重",
};

const CLASSES = {
  dragging: "is-dragging",
  dropBefore: "drop-before",
  dropAfter: "drop-after",
};

const $ = (selector) => document.querySelector(selector);
const elements = {
  list: $("#list"),
  filter: $("#filter"),
  progress: $("#progress"),
  char: $("#char"),
  file: $("#file"),
  code: $("#code"),
  slots: $("#slots"),
  modes: document.querySelectorAll("[data-mode]"),
  numbers: $("#numbers"),
  done: $("#done"),
  canvas: $("#canvas"),
  previewLarge: $("#preview-large"),
  previewSmall: $("#preview-small"),
  regions: $("#regions"),
};

const app = {
  entries: [], // [{file, char, letter}]
  fileLabels: {}, // from component_labels.json
  localLabels: {}, // edits kept in the browser
  glyphByFile: new Map(),
  currentIndex: 0,
  activeSlot: 0, // null = eraser
  mode: "pick",
  isShowingNumbers: false,
  drawing: null, // {kind: "box"|"polygon", points}
  selectedRegion: null, // index of the region being adjusted
  activeVertex: null, // index of the last corner touched in the selected region
  regionDrag: null,
  draggedRegion: null, // index of the region being dragged in the 裁切區域 list
  slotMenu: null, // {element, regionIndex} while the right-click slot menu is open // {label, kind: "vertex"|"boxEdge"|"body", index, start, originalPoints, isBox, hasMoved, hasChange}
  lastVertexPress: null, // {vertex, time}, to spot a double press on a corner
  historyByFile: new Map(), // file → {past: [label], future: [label]} for undo/redo
};

const colorOfSlot = (slot) =>
  slot === null || slot === undefined ? UNASSIGNED_COLOR : SLOT_COLORS[slot] || UNASSIGNED_COLOR;

// ===== Data =====

function listEntries(auxForms) {
  const entries = [];
  for (const [letter, key] of Object.entries(auxForms)) {
    for (const row of key.rows || []) {
      for (const form of row.fuzhu_zixing || []) {
        for (const example of form.zili || []) {
          entries.push({ file: example.file, char: example.label, letter: letter.toLowerCase() });
        }
      }
    }
  }
  return entries;
}

function readLocalLabels() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

const isNewer = (label, other) => (label?.updatedAt || 0) >= (other?.updatedAt || 0);

/**
 * Save edits, merging per character with what is already stored so another
 * open tab's newer edits are never overwritten. `file` limits the write to
 * one character; without it every local label is merged in.
 */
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

// Another tab saved: take its newer edits so this tab shows them and keeps them
window.addEventListener("storage", (event) => {
  if (event.key !== STORAGE_KEY || !event.newValue) return;
  const stored = JSON.parse(event.newValue);
  for (const [key, label] of Object.entries(stored)) {
    if (!isNewer(app.localLabels[key], label)) app.localLabels[key] = label;
  }
  if (!app.regionDrag) {
    renderList();
    renderEditor();
  }
});

function labelOf(file) {
  const local = app.localLabels[file];
  const fromFile = app.fileLabels[file];
  // A newer file entry (e.g. a fresh draft) wins over an older browser edit
  if (local && fromFile && (fromFile.updatedAt || 0) > (local.updatedAt || 0)) return fromFile;
  // A local edit made before the code was filled in should not hide it
  if (local && !local.code && fromFile?.code) return { ...local, code: fromFile.code };
  return local || fromFile || null;
}

function currentEntry() {
  return app.entries[app.currentIndex];
}

function currentLabel() {
  const entry = currentEntry();
  return (
    labelOf(entry.file) || { char: entry.char, code: "", groups: {}, regions: [], isDone: false }
  );
}

function historyOf(file) {
  if (!app.historyByFile.has(file)) app.historyByFile.set(file, { past: [], future: [] });
  return app.historyByFile.get(file);
}

/** Store a label for the current character without touching undo history */
function writeCurrentLabel(label) {
  const file = currentEntry().file;
  app.localLabels[file] = { ...structuredClone(label), updatedAt: Date.now() };
  writeLocalLabels(file);
  renderList();
  renderEditor();
}

/** Every edit goes through here, so each one can be undone and redone */
function saveLabel(label) {
  const history = historyOf(currentEntry().file);
  history.past.push(structuredClone(currentLabel()));
  if (history.past.length > MAX_HISTORY) history.past.shift();
  history.future = [];
  writeCurrentLabel(label);
}

function updateLabel(change) {
  const label = structuredClone(currentLabel());
  change(label);
  saveLabel(label);
}

function labelStatus(label) {
  if (!label) return "none";
  if (label.isDone) return "done";
  if (label.isDraft) return "draft";
  const hasWork = Object.keys(label.groups || {}).length || (label.regions || []).length;
  return hasWork ? "partial" : "none";
}

/**
 * The highlighted (orange) groups are the example's 輔助字形, so they belong
 * to the key whose table the example is in. Fill that in once a code is set.
 */
function prefillHighlightGroups(label, glyph, letter) {
  if (Object.keys(label.groups || {}).length) return;
  const slot = label.code.indexOf(letter);
  if (slot < 0) return;
  label.groups = {};
  glyph.groups.forEach((group, index) => {
    if (group.isHighlight) label.groups[index] = slot;
  });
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

// ===== Rendering =====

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

function renderSlots(code) {
  const buttons = [...code].map((letter, slot) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(app.activeSlot === slot));
    button.style.borderColor = SLOT_COLORS[slot];
    button.innerHTML = `<span class="swatch" style="background:${SLOT_COLORS[slot]}"></span>${
      slot + 1
    } ${letter.toUpperCase()} ${KEY_NAMES[letter] || ""}`;
    button.addEventListener("click", () => selectSlot(slot));
    return button;
  });
  const eraser = document.createElement("button");
  eraser.type = "button";
  eraser.setAttribute("role", "radio");
  eraser.setAttribute("aria-checked", String(app.activeSlot === null));
  eraser.innerHTML = `<span class="swatch" style="background:${UNASSIGNED_COLOR}"></span>0 清除`;
  eraser.addEventListener("click", () => selectSlot(null));
  elements.slots.replaceChildren(...buttons, eraser);
}

function pointsAttribute(points) {
  return points.map((point) => point.join(",")).join(" ");
}

function renderCanvas(glyph, label) {
  const canvas = elements.canvas;
  canvas.setAttribute("viewBox", glyph.viewBox);
  canvas.dataset.mode = app.mode;

  const isAdjusting = app.mode === "edit";
  const regions = label.regions || [];
  const outline = (region, index) =>
    `<polygon points="${pointsAttribute(region.points)}" data-region="${index}" fill="${
      isAdjusting ? colorOfSlot(region.slot) : "none"
    }" fill-opacity="${isAdjusting ? 0.08 : 0}" stroke="${colorOfSlot(region.slot)}" stroke-width="${
      index === app.selectedRegion ? 1.4 : 0.8
    }" stroke-dasharray="${index === app.selectedRegion ? "none" : "3 2"}" pointer-events="${
      isAdjusting ? "all" : "none"
    }"/>` +
    `<text class="group-number" x="${region.points[0][0] + 2}" y="${
      region.points[0][1] + 8
    }">R${index + 1}</text>`;
  // The selected region is drawn last so it is on top for dragging
  const outlines =
    regions.map((region, index) => (index === app.selectedRegion ? "" : outline(region, index))).join("") +
    (regions[app.selectedRegion] ? outline(regions[app.selectedRegion], app.selectedRegion) : "") +
    (isAdjusting
      ? regions
          .map((region, index) => (index === app.selectedRegion ? "" : renderRegionHandles(region, index)))
          .join("") + renderRegionHandles(regions[app.selectedRegion], app.selectedRegion)
      : "");

  const numbers = app.isShowingNumbers
    ? glyph.groups
        .map(
          (group, index) =>
            `<text class="group-number" text-anchor="middle" x="${
              group.bbox.x + group.bbox.width / 2
            }" y="${group.bbox.y + group.bbox.height / 2 + 3}">${index}</text>`
        )
        .join("")
    : "";

  canvas.innerHTML =
    renderLabelledGlyph(glyph, label, colorOfSlot, "canvas") +
    outlines +
    numbers +
    renderDrawing();
}

/** The box or polygon being drawn, with its corners marked */
function renderDrawing() {
  if (!app.drawing?.points.length) return "";
  const color = colorOfSlot(app.activeSlot);
  const unit = screenPixelsToGlyph(1);
  const vertexRadius = 4 * unit;

  if (app.drawing.kind === "box") {
    const corners = boxCorners(...app.drawing.points);
    return `<polygon points="${pointsAttribute(corners)}" fill="${color}" fill-opacity="0.15" stroke="${color}" stroke-width="${
      2 * unit
    }" pointer-events="none"/>`;
  }

  const { points, cursor } = app.drawing;
  const isClosable = isNearFirstPoint(cursor);
  const shape = `<polygon points="${pointsAttribute(points)}" fill="${color}" fill-opacity="0.15" stroke="none" pointer-events="none"/>`;
  const edges = `<polyline points="${pointsAttribute(points)}" fill="none" stroke="${color}" stroke-width="${
    2 * unit
  }" pointer-events="none"/>`;
  const rubberBand = cursor
    ? `<line x1="${points.at(-1)[0]}" y1="${points.at(-1)[1]}" x2="${
        isClosable ? points[0][0] : cursor[0]
      }" y2="${isClosable ? points[0][1] : cursor[1]}" stroke="${color}" stroke-width="${
        1.5 * unit
      }" stroke-dasharray="${4 * unit} ${3 * unit}" pointer-events="none"/>`
    : "";
  const vertices = points
    .map((point, index) => {
      const isFirst = index === 0;
      const radius = isFirst ? (isClosable ? 2.4 : 1.6) * vertexRadius : vertexRadius;
      const fill = isFirst && isClosable ? color : "#fff";
      return `<circle cx="${point[0]}" cy="${point[1]}" r="${radius}" fill="${fill}" stroke="${color}" stroke-width="${
        2 * unit
      }" pointer-events="none"/>`;
    })
    .join("");
  return shape + edges + rubberBand + vertices;
}

/**
 * Whether a region is an axis-aligned box (drawn with 方框 and still that
 * shape). Boxes are adjusted like boxes: edges drag, corners stay square.
 * @param {number[][]} points
 */
function isBox(points) {
  if (points.length !== 4) return false;
  const isSame = (a, b) => Math.abs(a - b) < 0.05;
  const edgeAxes = points.map((point, i) => {
    const next = points[(i + 1) % 4];
    if (isSame(point[1], next[1])) return "h";
    if (isSame(point[0], next[0])) return "v";
    return null;
  });
  return (
    edgeAxes.every(Boolean) &&
    edgeAxes[0] !== edgeAxes[1] &&
    edgeAxes[0] === edgeAxes[2] &&
    edgeAxes[1] === edgeAxes[3]
  );
}

/**
 * Handles of a region: a corner dot per point (drag to move, double-click
 * or right-click to remove), and on each edge a dot (polygon: drag to add a
 * corner) or a bar (box: drag to move that edge). Every region shows them,
 * so none needs selecting first.
 */
function renderRegionHandles(region, regionIndex) {
  if (!region) return "";
  const color = colorOfSlot(region.slot);
  const unit = screenPixelsToGlyph(1);
  const { points } = region;
  const isSelected = regionIndex === app.selectedRegion;
  const activeVertex = isSelected ? app.activeVertex : null;
  const isBoxRegion = isBox(points);
  const midpoints = points
    .map((point, index) => {
      const next = points[(index + 1) % points.length];
      const midX = (point[0] + next[0]) / 2;
      const midY = (point[1] + next[1]) / 2;
      if (isBoxRegion) {
        const isHorizontal = Math.abs(point[1] - next[1]) < 0.05;
        const [width, height] = isHorizontal ? [14 * unit, 5 * unit] : [5 * unit, 14 * unit];
        return `<rect x="${midX - width / 2}" y="${midY - height / 2}" width="${width}" height="${height}" rx="${
          2 * unit
        }" fill="${color}" fill-opacity="0.6" stroke="#fff" stroke-width="${unit}" pointer-events="none"/>`;
      }
      return `<circle cx="${midX}" cy="${midY}" r="${4.5 * unit}" fill="${color}" fill-opacity="0.45" stroke="#fff" stroke-width="${unit}" pointer-events="none"/>`;
    })
    .join("");
  const corners = points
    .map(
      (point, index) =>
        `<circle data-vertex="${index}" cx="${point[0]}" cy="${point[1]}" r="${
          (index === activeVertex ? 6.5 : isSelected ? 5.5 : 4.5) * unit
        }" fill="${index === activeVertex ? color : "#fff"}" stroke="${color}" stroke-width="${
          2 * unit
        }" pointer-events="none"/>`
    )
    .join("");
  return midpoints + corners;
}

/** Region indexes in hit-test order: the selected region first, then the rest from the top */
function regionsByReach() {
  const count = currentLabel().regions?.length || 0;
  const order = [...Array(count).keys()].reverse();
  if (app.selectedRegion !== null && app.selectedRegion < count) {
    order.splice(order.indexOf(app.selectedRegion), 1);
    order.unshift(app.selectedRegion);
  }
  return order;
}

/**
 * Find the first point of any region (corners, or edge middles) within reach
 * @param {number[]} point
 * @param {(points: number[][], index: number) => number[]} pointAt where index sits
 * @returns {{region: number, index: number}|null}
 */
function handleNear(point, pointAt, isEligible = () => true) {
  const regions = currentLabel().regions || [];
  const reach = screenPixelsToGlyph(VERTEX_REACH_PX);
  for (const region of regionsByReach()) {
    const { points } = regions[region];
    if (!isEligible(points)) continue;
    const index = points.findIndex((_, i) => {
      const [x, y] = pointAt(points, i);
      return Math.hypot(x - point[0], y - point[1]) <= reach;
    });
    if (index >= 0) return { region, index };
  }
  return null;
}

/** The region corner within reach of a point, if any */
function vertexNear(point) {
  return handleNear(point, (points, i) => points[i]);
}

/** The polygon edge whose middle dot is within reach of a point, if any (boxes excluded) */
function edgeMidNear(point) {
  return handleNear(
    point,
    (points, i) => {
      const next = points[(i + 1) % points.length];
      return [(points[i][0] + next[0]) / 2, (points[i][1] + next[1]) / 2];
    },
    (points) => !isBox(points)
  );
}

function distanceToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * The box edge within reach of a point, anywhere along it
 * @returns {{region: number, index: number, axis: "h"|"v"}|null}
 */
function boxEdgeNear(point) {
  const regions = currentLabel().regions || [];
  const reach = screenPixelsToGlyph(EDGE_REACH_PX);
  for (const region of regionsByReach()) {
    const { points } = regions[region];
    if (!isBox(points)) continue;
    for (let index = 0; index < 4; index++) {
      const next = points[(index + 1) % 4];
      if (distanceToSegment(point, points[index], next) <= reach) {
        const axis = Math.abs(points[index][1] - next[1]) < 0.05 ? "h" : "v";
        return { region, index, axis };
      }
    }
  }
  return null;
}

/** Length in glyph units of `pixels` screen pixels on the canvas */
function screenPixelsToGlyph(pixels) {
  const scale = elements.canvas.getScreenCTM()?.a || 1;
  return pixels / scale;
}

/** Whether a point would close the polygon being drawn (needs 3+ corners) */
function isNearFirstPoint(point) {
  const points = app.drawing?.points;
  if (!point || !points || points.length < 3) return false;
  const distance = Math.hypot(point[0] - points[0][0], point[1] - points[0][1]);
  return distance <= screenPixelsToGlyph(CLOSE_RADIUS_PX);
}

function renderPreviews(glyph, label) {
  for (const [svg, prefix] of [
    [elements.previewLarge, "large"],
    [elements.previewSmall, "small"],
  ]) {
    svg.setAttribute("viewBox", glyph.viewBox);
    svg.innerHTML = renderLabelledGlyph(glyph, label, colorOfSlot, prefix);
  }
}

/**
 * Reorder regions by their list position. The list shows the frontmost
 * region first (like layers in an image editor), while label.regions keeps
 * paint order: later entries cover earlier ones.
 */
function moveRegionInList(fromIndex, listPosition) {
  const regions = currentLabel().regions || [];
  const listOrder = regions.map((_, index) => index).reverse();
  listOrder.splice(listOrder.indexOf(fromIndex), 1);
  listOrder.splice(listPosition, 0, fromIndex);
  const paintOrder = listOrder.reverse();
  if (paintOrder.every((index, position) => index === position)) return;
  const selected = app.selectedRegion;
  app.selectedRegion = selected === null ? null : paintOrder.indexOf(selected);
  app.activeVertex = null;
  updateLabel((draft) => (draft.regions = paintOrder.map((index) => draft.regions[index])));
}

function clearDropMarkers() {
  for (const item of elements.regions.children) {
    item.classList.remove(CLASSES.dropBefore, CLASSES.dropAfter);
  }
}

function renderRegions(label) {
  const regions = label.regions || [];
  elements.regions.replaceChildren(
    ...regions.map((region, index) => ({ region, index })).reverse().map(({ region, index }) => {
      const item = document.createElement("li");
      item.classList.toggle("is-selected", index === app.selectedRegion);
      item.draggable = true;
      item.addEventListener("dragstart", (event) => {
        app.draggedRegion = index;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(index));
        item.classList.add(CLASSES.dragging);
      });
      item.addEventListener("dragend", () => {
        app.draggedRegion = null;
        item.classList.remove(CLASSES.dragging);
        clearDropMarkers();
      });
      item.addEventListener("dragover", (event) => {
        if (app.draggedRegion == null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const { top, height } = item.getBoundingClientRect();
        const isAbove = event.clientY < top + height / 2;
        clearDropMarkers();
        item.classList.add(isAbove ? CLASSES.dropBefore : CLASSES.dropAfter);
      });
      item.addEventListener("drop", (event) => {
        if (app.draggedRegion == null) return;
        event.preventDefault();
        const { top, height } = item.getBoundingClientRect();
        const isAbove = event.clientY < top + height / 2;
        const items = [...elements.regions.children];
        const fromPosition = items.findIndex((other) => other.classList.contains(CLASSES.dragging));
        let position = items.indexOf(item) + (isAbove ? 0 : 1);
        if (fromPosition !== -1 && fromPosition < position) position--;
        const fromIndex = app.draggedRegion;
        app.draggedRegion = null;
        clearDropMarkers();
        moveRegionInList(fromIndex, position);
      });
      item.title = "點一下調整這個區域；拖曳改變上下層（上面的蓋住下面的）";
      item.addEventListener("click", (event) => {
        if (event.target.closest("button")) return;
        selectRegion(index);
      });
      const letter = label.code[region.slot] || "?";
      const target =
        region.slot === null
          ? "0 清除（灰）"
          : `${region.slot + 1} ${letter.toUpperCase()} ${KEY_NAMES[letter] || ""}`;
      item.innerHTML = `<span class="swatch" style="color:${colorOfSlot(region.slot)}">■</span> R${
        index + 1
      } → ${target}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "刪除";
      remove.addEventListener("click", () =>
        updateLabel((draft) => draft.regions.splice(index, 1))
      );
      item.append(remove);
      item.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openSlotMenu(index, event.clientX, event.clientY);
      });
      return item;
    })
  );
}

let renderToken = 0;

async function renderEditor() {
  const token = ++renderToken;
  const entry = currentEntry();
  // While a region is being dragged, show the unsaved working copy
  const label = app.regionDrag?.label || currentLabel();
  if (app.selectedRegion !== null && !label.regions?.[app.selectedRegion]) {
    app.selectedRegion = null;
    app.activeVertex = null;
  }
  elements.char.textContent = entry.char;
  elements.file.textContent = entry.file;
  if (document.activeElement !== elements.code) elements.code.value = label.code.toUpperCase();
  elements.done.checked = Boolean(label.isDone);
  elements.numbers.checked = app.isShowingNumbers;
  for (const button of elements.modes) {
    button.setAttribute("aria-checked", String(button.dataset.mode === app.mode));
  }
  renderSlots(label.code);
  renderRegions(label);

  const glyph = await loadGlyph(entry.file);
  if (token !== renderToken) return;
  // A code set outside the tool (e.g. in component_labels.json) gets the
  // same highlight prefill as one typed here
  if (label.code && !Object.keys(label.groups || {}).length && !label.regions?.length) {
    const prefilled = structuredClone(label);
    prefillHighlightGroups(prefilled, glyph, entry.letter);
    if (Object.keys(prefilled.groups || {}).length) {
      saveLabel(prefilled);
      return;
    }
  }
  renderCanvas(glyph, label);
  renderPreviews(glyph, label);
}

// ===== Actions =====

function goTo(index) {
  app.currentIndex = (index + app.entries.length) % app.entries.length;
  app.drawing = null;
  app.selectedRegion = null;
  app.activeVertex = null;
  app.regionDrag = null;
  const label = currentLabel();
  if (app.activeSlot !== null && app.activeSlot >= label.code.length) app.activeSlot = 0;
  if (app.mode === "edit") autoSelectRegion();
  // The hash keeps the character across reloads and the switch to 輔助字形配對
  history.replaceState(null, "", `#${currentEntry().file}`);
  $("#switch-task").href = `pairing.html${location.search}#${currentEntry().file}`;
  renderList();
  renderEditor();
  elements.list.querySelector(".is-current")?.scrollIntoView({ block: "nearest" });
}

/** The newest region of a code slot, or null */
function newestRegionOfSlot(slot) {
  const regions = currentLabel().regions || [];
  for (let index = regions.length - 1; index >= 0; index--) {
    if (regions[index].slot === slot) return index;
  }
  return null;
}

/** Select a region and the code slot it belongs to, so the two never disagree */
function focusRegion(index) {
  app.selectedRegion = index;
  const region = currentLabel().regions?.[index];
  if (region) app.activeSlot = region.slot;
}

/**
 * On entering 調整 (or another character while in it): select the newest
 * region of the current slot, else the newest region of any slot
 */
function autoSelectRegion() {
  app.activeVertex = null;
  const regions = currentLabel().regions || [];
  const ofSlot = newestRegionOfSlot(app.activeSlot);
  if (ofSlot !== null) focusRegion(ofSlot);
  else if (regions.length) focusRegion(regions.length - 1);
  else app.selectedRegion = null;
}

function selectSlot(slot) {
  if (slot !== null && slot >= currentLabel().code.length) return;
  app.activeSlot = slot;
  // In 調整 a region only stays selected if it belongs to the chosen slot
  if (app.mode === "edit") {
    app.selectedRegion = newestRegionOfSlot(slot);
    app.activeVertex = null;
  }
  renderEditor();
}

/** Shift+1–5 in 調整: move the selected region to another slot; Shift+0 makes it an eraser */
function recolorSelectedRegion(slot) {
  if (app.selectedRegion === null || (slot !== null && slot >= currentLabel().code.length)) return;
  app.activeSlot = slot;
  updateLabel((label) => (label.regions[app.selectedRegion].slot = slot));
}

/** Is the point inside the polygon (even–odd ray cast)? */
function isPointInPolygon([x, y], points) {
  let isInside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) isInside = !isInside;
  }
  return isInside;
}

/** The topmost (newest) region under a point, or null */
function regionAt(point) {
  const regions = currentLabel().regions || [];
  for (let index = regions.length - 1; index >= 0; index--) {
    if (isPointInPolygon(point, regions[index].points)) return index;
  }
  return null;
}

function closeSlotMenu() {
  if (!app.slotMenu) return;
  app.slotMenu.element.remove();
  app.slotMenu = null;
}

/** Set a region's slot (null = eraser) as one undoable step */
function assignRegionSlot(regionIndex, slot) {
  closeSlotMenu();
  const label = currentLabel();
  if (!label.regions?.[regionIndex]) return;
  if (slot !== null && slot >= label.code.length) return;
  app.activeSlot = slot;
  if (app.mode === "edit") app.selectedRegion = regionIndex;
  if (label.regions[regionIndex].slot === slot) {
    renderEditor();
    return;
  }
  updateLabel((draft) => (draft.regions[regionIndex].slot = slot));
}

/** Right-click menu on a region: pick its code slot (1–5) or 0 for the eraser */
function openSlotMenu(regionIndex, clientX, clientY) {
  closeSlotMenu();
  const label = currentLabel();
  const region = label.regions?.[regionIndex];
  if (!region) return;
  const menu = document.createElement("div");
  menu.className = "slot-menu";
  menu.setAttribute("role", "menu");
  const heading = document.createElement("div");
  heading.className = "slot-menu-title";
  heading.textContent = `R${regionIndex + 1} 改成`;
  menu.append(heading);
  const addItem = (slot, text) => {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String(region.slot === slot));
    item.innerHTML = `<span class="swatch" style="background:${colorOfSlot(slot)}"></span>${text}`;
    item.addEventListener("click", () => assignRegionSlot(regionIndex, slot));
    menu.append(item);
  };
  [...label.code].forEach((letter, slot) =>
    addItem(slot, `${slot + 1} ${letter.toUpperCase()} ${KEY_NAMES[letter] || ""}`)
  );
  addItem(null, "0 清除（灰）");
  document.body.append(menu);
  // Keep the menu on screen
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(clientX, innerWidth - width - 4)}px`;
  menu.style.top = `${Math.min(clientY, innerHeight - height - 4)}px`;
  app.slotMenu = { element: menu, regionIndex };
}

function selectMode(mode) {
  app.mode = mode;
  app.drawing = null;
  if (mode === "edit") {
    autoSelectRegion();
  } else {
    app.selectedRegion = null;
    app.activeVertex = null;
  }
  renderEditor();
}

function selectRegion(index) {
  app.mode = "edit";
  app.drawing = null;
  focusRegion(index);
  app.activeVertex = null;
  renderEditor();
}

function deleteVertex(vertexIndex) {
  const region = currentLabel().regions?.[app.selectedRegion];
  if (!region || region.points.length <= MIN_REGION_POINTS) return;
  app.activeVertex = null;
  updateLabel((label) => label.regions[app.selectedRegion].points.splice(vertexIndex, 1));
}

/** Delete in 調整 mode: the active corner if there is one, else the selected region */
function deleteSelection() {
  if (app.selectedRegion === null) return false;
  if (app.activeVertex !== null) {
    deleteVertex(app.activeVertex);
  } else {
    const index = app.selectedRegion;
    app.selectedRegion = null;
    updateLabel((label) => label.regions.splice(index, 1));
  }
  return true;
}

/**
 * @param {"vertex"|"boxEdge"|"body"} kind
 * @param {number} [index] corner (vertex) or edge (boxEdge) being dragged
 * @param {Object} [changedLabel] working copy that already holds a change
 *   (a new corner), so the change and the drag are saved as one undo step
 *   even if the pointer never moves
 */
function startRegionDrag(event, kind, index, changedLabel) {
  elements.canvas.setPointerCapture(event.pointerId);
  const label = changedLabel || structuredClone(currentLabel());
  const originalPoints = structuredClone(label.regions[app.selectedRegion].points);
  app.regionDrag = {
    label,
    kind,
    index,
    start: toGlyphPoint(event),
    originalPoints,
    isBox: isBox(originalPoints),
    hasMoved: false,
    hasChange: Boolean(changedLabel),
  };
}

function moveRegionDrag(event) {
  const drag = app.regionDrag;
  const point = toGlyphPoint(event);
  const dx = point[0] - drag.start[0];
  const dy = point[1] - drag.start[1];
  if (!drag.hasMoved && Math.hypot(dx, dy) < screenPixelsToGlyph(2)) return;
  drag.hasMoved = true;
  const round = (value) => Math.round(value * 10) / 10;
  const region = drag.label.regions[app.selectedRegion];
  const original = drag.originalPoints;
  if (drag.kind === "vertex" && drag.isBox) {
    // Box corner: the two neighbouring corners follow, so it stays a box
    const points = structuredClone(original);
    const corner = original[drag.index];
    points[drag.index] = point;
    for (const neighbour of [(drag.index + 1) % 4, (drag.index + 3) % 4]) {
      if (Math.abs(original[neighbour][0] - corner[0]) < 0.05) points[neighbour][0] = point[0];
      if (Math.abs(original[neighbour][1] - corner[1]) < 0.05) points[neighbour][1] = point[1];
    }
    region.points = points;
  } else if (drag.kind === "vertex") {
    region.points[drag.index] = point;
  } else if (drag.kind === "boxEdge") {
    // Box edge: both its corners move across, along the edge's normal
    const points = structuredClone(original);
    const ends = [drag.index, (drag.index + 1) % 4];
    const isHorizontal = Math.abs(original[ends[0]][1] - original[ends[1]][1]) < 0.05;
    for (const end of ends) {
      if (isHorizontal) points[end][1] = round(original[end][1] + dy);
      else points[end][0] = round(original[end][0] + dx);
    }
    region.points = points;
  } else {
    region.points = original.map(([x, y]) => [round(x + dx), round(y + dy)]);
  }
  renderEditor();
}

function endRegionDrag() {
  const drag = app.regionDrag;
  app.regionDrag = null;
  if (drag.hasMoved || drag.hasChange) saveLabel(drag.label);
  else renderEditor();
}

/** What a press at this point would grab in 調整 mode */
function adjustTargetAt(point, eventTarget) {
  const vertex = vertexNear(point);
  if (vertex) return { kind: "vertex", ...vertex };
  const boxEdge = boxEdgeNear(point);
  if (boxEdge) return { kind: "boxEdge", ...boxEdge };
  const edgeMid = edgeMidNear(point);
  if (edgeMid) return { kind: "edgeMid", ...edgeMid };
  if (eventTarget?.dataset?.region !== undefined) {
    return { kind: "body", region: Number(eventTarget.dataset.region) };
  }
  return null;
}

/** Show what a drag would do: grab a corner, move an edge, add a corner, move the region */
function updateAdjustCursor(event) {
  const target = adjustTargetAt(toGlyphPoint(event), event.target);
  const cursorByKind = { vertex: "grab", edgeMid: "copy", body: "move" };
  let cursor = target ? cursorByKind[target.kind] : "";
  if (target?.kind === "boxEdge") cursor = target.axis === "h" ? "ns-resize" : "ew-resize";
  elements.canvas.style.cursor = cursor || "";
}

function handleAdjustPointerDown(event) {
  if (event.button === 2) return; // right-click is handled by contextmenu
  const point = toGlyphPoint(event);
  const target = adjustTargetAt(point, event.target);
  // A second press on the same corner soon after the first removes it. The
  // canvas re-renders between presses, so the browser's dblclick is unreliable.
  const lastPress = app.lastVertexPress;
  const isVertex = target?.kind === "vertex";
  app.lastVertexPress = isVertex ? { region: target.region, index: target.index, time: event.timeStamp } : null;
  const isDoublePress =
    isVertex &&
    lastPress?.region === target.region &&
    lastPress?.index === target.index &&
    event.timeStamp - lastPress.time < DOUBLE_PRESS_MS;

  if (!target) {
    // Empty space: keep the region selected, just let go of the corner
    app.activeVertex = null;
    renderEditor();
    return;
  }
  focusRegion(target.region);
  if (isDoublePress) {
    app.lastVertexPress = null;
    deleteVertex(target.index);
  } else if (target.kind === "vertex") {
    app.activeVertex = target.index;
    startRegionDrag(event, "vertex", target.index);
    renderEditor();
  } else if (target.kind === "boxEdge") {
    app.activeVertex = null;
    startRegionDrag(event, "boxEdge", target.index);
    renderEditor();
  } else if (target.kind === "edgeMid") {
    // Add a corner on this polygon edge and drag it right away
    const insertAt = target.index + 1;
    const label = structuredClone(currentLabel());
    label.regions[app.selectedRegion].points.splice(insertAt, 0, point);
    app.activeVertex = insertAt;
    startRegionDrag(event, "vertex", insertAt, label);
    renderEditor();
  } else {
    app.activeVertex = null;
    startRegionDrag(event, "body");
    renderEditor();
  }
}

async function setCode(rawCode) {
  const code = rawCode.toLowerCase().replace(/[^a-z]/g, "").slice(0, MAX_CODE_LENGTH);
  const glyph = await loadGlyph(currentEntry().file);
  updateLabel((label) => {
    label.code = code;
    // Drop slots the shorter code no longer has
    for (const [group, slot] of Object.entries(label.groups)) {
      if (slot >= code.length) delete label.groups[group];
    }
    label.regions = label.regions.filter((region) => region.slot === null || region.slot < code.length);
    prefillHighlightGroups(label, glyph, currentEntry().letter);
  });
}

function assignGroup(groupIndex) {
  updateLabel((label) => {
    if (app.activeSlot === null || label.groups[groupIndex] === app.activeSlot) {
      delete label.groups[groupIndex];
    } else {
      label.groups[groupIndex] = app.activeSlot;
    }
  });
}

// With the eraser (0) a region paints grey, to take strokes out of a slot
function addRegion(points) {
  updateLabel((label) => label.regions.push({ slot: app.activeSlot, points }));
}

function boxCorners([x1, y1], [x2, y2]) {
  return [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
}

function toGlyphPoint(event) {
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
    elements.canvas.getScreenCTM().inverse()
  );
  return [Math.round(point.x * 10) / 10, Math.round(point.y * 10) / 10];
}

function finishPolygon() {
  if (app.drawing?.kind === "polygon" && app.drawing.points.length >= 3) {
    const points = app.drawing.points;
    app.drawing = null;
    addRegion(points);
  }
}

/**
 * Undo the last edit of this character. While a polygon is being drawn,
 * step back through its corners instead.
 */
function undo() {
  if (app.drawing?.kind === "polygon" && app.drawing.points.length) {
    app.drawing.undonePoints ??= [];
    app.drawing.undonePoints.push(app.drawing.points.pop());
    renderEditor();
    return;
  }
  const history = historyOf(currentEntry().file);
  if (!history.past.length) return;
  history.future.push(structuredClone(currentLabel()));
  app.activeVertex = null;
  writeCurrentLabel(history.past.pop());
}

/** Redo what undo took back */
function redo() {
  if (app.drawing?.kind === "polygon" && app.drawing.undonePoints?.length) {
    app.drawing.points.push(app.drawing.undonePoints.pop());
    renderEditor();
    return;
  }
  const history = historyOf(currentEntry().file);
  if (!history.future.length) return;
  history.past.push(structuredClone(currentLabel()));
  app.activeVertex = null;
  writeCurrentLabel(history.future.pop());
}

function cancelDrawing() {
  app.drawing = null;
  renderEditor();
}

function download(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: filename });
  link.click();
  URL.revokeObjectURL(url);
}

// ===== Events =====

function bindEvents() {
  elements.filter.addEventListener("change", renderList);
  $("#prev").addEventListener("click", () => goTo(app.currentIndex - 1));
  $("#next").addEventListener("click", () => goTo(app.currentIndex + 1));
  elements.code.addEventListener("input", () => setCode(elements.code.value));
  elements.done.addEventListener("change", () =>
    updateLabel((label) => (label.isDone = elements.done.checked))
  );
  elements.numbers.addEventListener("change", () => {
    app.isShowingNumbers = elements.numbers.checked;
    renderEditor();
  });
  for (const button of elements.modes) {
    button.addEventListener("click", () => selectMode(button.dataset.mode));
  }

  const canvas = elements.canvas;
  canvas.addEventListener("pointerdown", (event) => {
    if (app.mode === "edit") {
      handleAdjustPointerDown(event);
    } else if (app.mode === "pick") {
      const group = event.target.closest?.("[data-group]");
      if (group) assignGroup(Number(group.dataset.group));
    } else if (app.mode === "box") {
      canvas.setPointerCapture(event.pointerId);
      const start = toGlyphPoint(event);
      app.drawing = { kind: "box", points: [start, start] };
    } else if (app.mode === "polygon") {
      const point = toGlyphPoint(event);
      // Clicking the first corner again closes the shape
      if (isNearFirstPoint(point)) {
        finishPolygon();
        return;
      }
      app.drawing ??= { kind: "polygon", points: [] };
      app.drawing.points.push(point);
      app.drawing.cursor = point;
      renderEditor();
    }
  });
  canvas.addEventListener("pointermove", (event) => {
    if (app.regionDrag) {
      moveRegionDrag(event);
      return;
    }
    if (app.mode === "edit") {
      updateAdjustCursor(event);
      return;
    }
    canvas.style.cursor = "";
    if (app.drawing?.kind === "box") {
      app.drawing.points[1] = toGlyphPoint(event);
    } else if (app.drawing?.kind === "polygon") {
      app.drawing.cursor = toGlyphPoint(event);
    } else {
      return;
    }
    renderEditor();
  });
  canvas.addEventListener("pointerup", () => {
    if (app.regionDrag) {
      endRegionDrag();
      return;
    }
    if (app.drawing?.kind !== "box") return;
    const [start, end] = app.drawing.points;
    app.drawing = null;
    const isBigEnough =
      Math.abs(end[0] - start[0]) >= MIN_BOX_SIZE && Math.abs(end[1] - start[1]) >= MIN_BOX_SIZE;
    if (isBigEnough) addRegion(boxCorners(start, end));
    else renderEditor();
  });

  // Right-click a corner of the selected region to remove it (double-press
  // is handled in handleAdjustPointerDown)
  // Right-click inside a region to pick its slot from a menu
  canvas.addEventListener("contextmenu", (event) => {
    const point = toGlyphPoint(event);
    if (app.mode === "edit") {
      const vertex = vertexNear(point);
      if (vertex !== null) {
        event.preventDefault();
        closeSlotMenu();
        app.selectedRegion = vertex.region;
        deleteVertex(vertex.index);
        return;
      }
    }
    if (app.drawing) return;
    const regionIndex = regionAt(point);
    if (regionIndex === null) return;
    event.preventDefault();
    openSlotMenu(regionIndex, event.clientX, event.clientY);
  });

  document.addEventListener("pointerdown", (event) => {
    if (app.slotMenu && !app.slotMenu.element.contains(event.target)) closeSlotMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (app.slotMenu) {
      const digit = /^Digit([0-5])$/.exec(event.code)?.[1];
      if (digit !== undefined) {
        event.preventDefault();
        assignRegionSlot(app.slotMenu.regionIndex, digit === "0" ? null : Number(digit) - 1);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeSlotMenu();
        return;
      }
      closeSlotMenu();
    }
    if (event.target === elements.code) {
      if (event.key === "Enter" || event.key === "Escape") elements.code.blur();
      return;
    }
    // ⌘Z / Ctrl+Z undo; ⌘⇧Z / Ctrl+Shift+Z / Ctrl+Y redo
    const isCommand = event.metaKey || event.ctrlKey;
    const typedKey = event.key.toLowerCase();
    if (isCommand && typedKey === "z") {
      if (event.shiftKey) redo();
      else undo();
      event.preventDefault();
      return;
    }
    if (isCommand && typedKey === "y") {
      redo();
      event.preventDefault();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    // Shift+1–5 types "!", "@"…, so read the physical key for the slot
    const shiftedDigit = event.shiftKey && /^Digit[0-5]$/.test(event.code) ? Number(event.code.at(-1)) : null;
    if (shiftedDigit !== null && app.mode === "edit") recolorSelectedRegion(shiftedDigit ? shiftedDigit - 1 : null);
    else if (key >= "1" && key <= "5") selectSlot(Number(key) - 1);
    else if (key === "0") selectSlot(null);
    else if (key === "v") selectMode("pick");
    else if (key === "b") selectMode("box");
    else if (key === "p") selectMode("polygon");
    else if (key === "e") selectMode("edit");
    else if (
      (key === "delete" || key === "backspace") &&
      app.mode === "edit" &&
      app.selectedRegion !== null
    )
      deleteSelection();
    else if (key === "n") {
      app.isShowingNumbers = !app.isShowingNumbers;
      renderEditor();
    } else if (key === "d") updateLabel((label) => (label.isDone = !label.isDone));
    else if (key === "z" && event.shiftKey) redo();
    else if (key === "z" || key === "backspace") undo();
    else if (key === "enter") finishPolygon();
    else if (key === "escape") {
      app.selectedRegion = null;
      app.activeVertex = null;
      cancelDrawing();
    }
    else if (key === "arrowleft") goTo(app.currentIndex - 1);
    else if (key === "arrowright") goTo(app.currentIndex + 1);
    else return;
    event.preventDefault();
  });

  $("#export").addEventListener("click", () =>
    download(formatLabels(mergedLabels()), "component_labels.json")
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
    goTo(app.currentIndex);
  });
  $("#discard").addEventListener("click", () => {
    if (!confirm("清除瀏覽器裡的所有修改？未匯出的標註會遺失。")) return;
    app.localLabels = {};
    app.historyByFile.clear();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage unavailable: nothing stored to clear
    }
    goTo(app.currentIndex);
  });
}

async function init() {
  const [auxForms, fileLabels] = await Promise.all([
    // no-store: these files change on disk while the tool is open, and a
    // cached copy would hide the change even after a reload
    fetch(PATHS.auxForms, { cache: "no-store" }).then((response) => response.json()),
    fetch(PATHS.labels, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : {}))
      .catch(() => ({})),
  ]);
  app.entries = listEntries(auxForms);
  app.fileLabels = fileLabels;
  app.localLabels = readLocalLabels();
  bindEvents();
  const startFile = decodeURIComponent(location.hash.slice(1));
  goTo(Math.max(app.entries.findIndex((entry) => entry.file === startFile), 0));
}

init();
