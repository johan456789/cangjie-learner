// Auxiliary view: renders panel with fuzhu strip and explanation

import { SELECTORS, CLASSES, SIMILAR_FORMS_TEXT, SHUO_MING_TEXT } from "../constants.js";
import { auxSvgUrl } from "./auxSvgSource.js";

let dom = null;

function ensureDom() {
  if (dom) return dom;
  const panel = document.querySelector(SELECTORS.auxPanel);
  const strip = panel ? panel.querySelector(".fuzhu-strip") : null;
  const explanation = panel ? panel.querySelector(".explanation") : null;
  const similarForms = panel
    ? panel.querySelector(SELECTORS.auxSimilarForms)
    : null;
  dom = {
    panel: panel,
    strip: strip,
    explanation: explanation,
    similarForms: similarForms,
  };
  if (dom.strip) dom.strip.setAttribute("aria-hidden", "true");
  if (dom.explanation) dom.explanation.setAttribute("aria-hidden", "true");
  if (dom.similarForms) dom.similarForms.setAttribute("aria-hidden", "true");
  return dom;
}

export function renderAuxPanel() {
  ensureDom();
  return dom;
}

/**
 * setAuxPanelVisible
 * Ensure the aux panel does not take layout space when hidden.
 * @param {boolean} show
 */
export function setAuxPanelVisible(show) {
  ensureDom();
  if (!dom || !dom.panel) return;
  dom.panel.style.display = show ? "block" : "none";
}

const REF_PATTERN = /<ref[^>]*>([\s\S]*?)<\/ref>/gi;
const SELF_CLOSING_REF_PATTERN = /<ref[^>]*\/>/gi;
const FILE_NAMESPACES = "File|Image|檔案|文件|圖像|圖片";
// [[File:x.svg|22px]], or an external link [https://… label]
const INLINE_PATTERN = new RegExp(
  `\\[\\[\\s*(?:${FILE_NAMESPACES})\\s*:\\s*([^|\\]]+)\\s*(?:\\|([^\\]]*))?\\]\\]` +
    `|\\[(https?:\\/\\/[^\\s\\]]+)(?:\\s+([^\\]]+))?\\]`,
  "gi"
);

function createInlineSvg(fileName, options) {
  const img = document.createElement("img");
  img.className = CLASSES.inlineSvg;
  img.alt = fileName || "svg";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.src = auxSvgUrl(fileName);
  // A size like 22px in the options sets the height
  const sizeMatch = /([0-9]{1,3})\s*px/i.exec(options);
  if (sizeMatch) img.style.height = `${parseInt(sizeMatch[1], 10)}px`;
  return img;
}

function createExternalLink(url, label) {
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label || SHUO_MING_TEXT.sourceLink;
  return link;
}

/** Inline wikitext (images, external links, text) as a fragment */
function renderInlineWikitext(text) {
  // -{…}- only stops MediaWiki's script conversion; keep what is inside
  const plain = text.replace(/-\{([\s\S]*?)\}-/g, "$1");
  const frag = document.createDocumentFragment();
  let lastIndex = 0;
  for (const match of plain.matchAll(INLINE_PATTERN)) {
    const preceding = plain.slice(lastIndex, match.index);
    if (preceding) frag.appendChild(document.createTextNode(preceding));
    const [, fileName, options, url, label] = match;
    frag.appendChild(
      url
        ? createExternalLink(url, (label || "").trim())
        : createInlineSvg((fileName || "").trim(), (options || "").trim())
    );
    lastIndex = match.index + match[0].length;
  }
  const tail = plain.slice(lastIndex);
  if (tail) frag.appendChild(document.createTextNode(tail));
  return frag;
}

/** The footnotes, folded into a <details> so the 說明 itself stays short */
function renderNotesDisclosure(notes) {
  const details = document.createElement("details");
  details.className = CLASSES.shuoMingNotes;
  const summary = document.createElement("summary");
  summary.textContent = SHUO_MING_TEXT.notesSummary;
  details.appendChild(summary);
  for (const note of notes) {
    const paragraph = document.createElement("p");
    paragraph.appendChild(renderInlineWikitext(note));
    details.appendChild(paragraph);
  }
  return details;
}

/**
 * Convert a subset of MediaWiki wikitext embedded in shuo_ming into DOM nodes.
 * - Replaces [[Image:*.svg|22px]] (and localized File namespaces) with inline <img>
 * - Removes <ref>...</ref> footnotes, or with showNotes folds them into a
 *   <details> after the text
 *
 * @param {HTMLElement} container
 * @param {string} wikitext
 * @param {{showNotes?: boolean}} [options]
 */
export function renderShuoMingWikitext(container, wikitext, { showNotes = false } = {}) {
  if (!container) return;
  // Self-closing refs first, so <ref name="a"/> is not read as an opening tag
  const text = (typeof wikitext === "string" ? wikitext : "").replace(SELF_CLOSING_REF_PATTERN, "");
  const notes = [...text.matchAll(REF_PATTERN)]
    .map((match) => match[1].trim())
    .filter(Boolean);
  const withoutRefs = text.replace(REF_PATTERN, "");

  container.textContent = "";
  container.appendChild(renderInlineWikitext(withoutRefs));
  if (showNotes && notes.length > 0) container.appendChild(renderNotesDisclosure(notes));
}

/**
 * Render the 相近字形辨析 comparison: the correct form first, then the
 * look-alike form(s) whose key was pressed, each with its distinguishing note.
 *
 * @param {HTMLElement} container
 * @param {Array<{shape:{type:string, file?:string, text?:string}, codeLabel:string, shuoMing:string, isTarget:boolean}>} rows
 */
function renderSimilarForms(container, rows) {
  container.textContent = "";
  if (rows.length === 0) return;

  const title = document.createElement("h2");
  title.className = CLASSES.similarFormsTitle;
  title.textContent = SIMILAR_FORMS_TEXT.title;
  container.appendChild(title);

  for (const row of rows) {
    const item = document.createElement("div");
    item.className = CLASSES.similarForm;
    item.classList.toggle(CLASSES.similarFormTarget, !!row.isTarget);

    const shape = document.createElement("div");
    shape.className = CLASSES.similarFormShape;
    if (row.shape?.type === "image") {
      const img = document.createElement("img");
      img.alt = row.shape.file;
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.src = auxSvgUrl(row.shape.file);
      shape.appendChild(img);
    } else {
      shape.textContent = row.shape?.text ?? "";
    }

    const role = document.createElement("div");
    role.className = CLASSES.similarFormRole;
    const roleText = row.isTarget
      ? SIMILAR_FORMS_TEXT.targetRole
      : SIMILAR_FORMS_TEXT.confusedRole;
    role.textContent = `${roleText}：${row.codeLabel}`;

    const note = document.createElement("div");
    note.className = CLASSES.similarFormNote;
    renderShuoMingWikitext(note, row.shuoMing);

    item.append(shape, role, note);
    container.appendChild(item);
  }
}

/**
 * applyAuxDetails
 * @param {{show:boolean, fuzhuFiles:string[], currentFuzhuIndex:number, shuoMingHtml:string, similarForms?:Array}} args
 */
export function applyAuxDetails(args) {
  ensureDom();
  if (!dom.panel) return;
  const show = !!(args && args.show);
  const files = (args && args.fuzhuFiles) || [];
  const currentIndex =
    typeof args.currentFuzhuIndex === "number" ? args.currentFuzhuIndex : -1;
  const html = (args && args.shuoMingHtml) || "";

  if (dom.strip) {
    // Rebuild strip
    dom.strip.textContent = "";
    for (let i = 0; i < files.length; i++) {
      const wrapper = document.createElement("span");
      wrapper.className = "fuzhu-item" + (i === currentIndex ? " current" : "");
      const img = document.createElement("img");
      img.alt = files[i];
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.src = auxSvgUrl(files[i]);
      wrapper.appendChild(img);
      dom.strip.appendChild(wrapper);
    }
  }

  if (dom.explanation) {
    renderShuoMingWikitext(dom.explanation, html);
  }

  if (dom.similarForms) {
    const rows = (show && args.similarForms) || [];
    renderSimilarForms(dom.similarForms, rows);
    dom.similarForms.setAttribute("aria-hidden", String(rows.length === 0));
  }

  // Toggle visibility cues without layout shift
  if (dom.strip) dom.strip.setAttribute("aria-hidden", String(!show));
  if (dom.explanation)
    dom.explanation.setAttribute("aria-hidden", String(!show));
}
