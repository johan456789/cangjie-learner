// Stats dialog: accuracy per mode, top confusions and the confusion matrix
import { SELECTORS, CLASSES, STATS_TEXT } from "../constants.js";
import {
  getKeystrokeLog,
  buildConfusionMatrix,
  summarizeAccuracy,
  findTopConfusions,
  findConfusionEntries,
  CANGJIE_KEYS,
} from "../state/keystrokeLog.js";
import { auxSvgUrl } from "./auxSvgSource.js";
import { findMatrixMaxima, computeCellShade } from "./matrixShading.js";

const MODE_ORDER = ["radical", "aux", "char"];

function formatPercent(fraction) {
  return `${Math.round(fraction * 100)}%`;
}

// "日 A": radical glyph with its key, so both layouts are readable
function formatKey(key, labels) {
  return `${labels[key] || ""} ${key.toUpperCase()}`.trim();
}

function createElement(tag, props = {}, children = []) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

function renderSummary(container, summary) {
  const cards = MODE_ORDER.filter((mode) => summary[mode]).map((mode) => {
    const { attempts, correct } = summary[mode];
    return createElement("div", { className: CLASSES.statsCard }, [
      createElement("div", {
        className: CLASSES.statsCardLabel,
        textContent: STATS_TEXT.modeNames[mode],
      }),
      createElement("div", {
        className: CLASSES.statsCardValue,
        textContent: formatPercent(correct / attempts),
      }),
      createElement("div", {
        className: CLASSES.statsCardNote,
        textContent: STATS_TEXT.attemptCount(mode, attempts),
      }),
    ]);
  });
  container.replaceChildren(...cards);
}

function renderTopConfusions(container, confusions, labels) {
  if (confusions.length === 0) {
    container.replaceChildren(
      createElement("li", {
        className: CLASSES.statsNone,
        textContent: STATS_TEXT.noConfusions,
      }),
    );
    return;
  }
  container.replaceChildren(
    ...confusions.map(({ expected, typed, count }) =>
      createElement("li", {
        textContent: STATS_TEXT.confusionLine(
          formatKey(expected, labels),
          formatKey(typed, labels),
          count,
        ),
      }),
    ),
  );
}

function renderMatrix(container, matrix, labels) {
  const hasData = CANGJIE_KEYS.some((key) =>
    Object.values(matrix[key]).some((count) => count > 0),
  );
  if (!hasData) {
    container.replaceChildren(
      createElement("p", { textContent: STATS_TEXT.noMatrixData }),
    );
    return;
  }

  const headerRow = createElement("tr", {}, [
    createElement("th", {
      scope: "col",
      className: CLASSES.matrixCorner,
      textContent: STATS_TEXT.matrixCorner,
    }),
    ...CANGJIE_KEYS.map((key) =>
      createElement("th", {
        scope: "col",
        textContent: labels[key] || key,
        title: formatKey(key, labels),
      }),
    ),
  ]);

  const maxima = findMatrixMaxima(matrix, CANGJIE_KEYS);

  // Every key gets a row, even without data, so the diagonal stays straight
  const bodyRows = CANGJIE_KEYS.map((expected) => {
    const row = matrix[expected];
    return createElement("tr", {}, [
      createElement("th", {
        scope: "row",
        textContent: formatKey(expected, labels),
      }),
      ...CANGJIE_KEYS.map((typed) => {
        const count = row[typed];
        const cell = createElement("td");
        if (count === 0) return cell;
        const isCorrect = typed === expected;
        const shade = computeCellShade(
          count,
          isCorrect ? maxima.correct : maxima.wrong,
        );
        cell.style.setProperty("--shade", shade.toFixed(3));
        // Dark shades need light text to stay readable
        if (shade > 0.55) cell.style.color = "white";
        cell.classList.add(
          isCorrect ? CLASSES.matrixCorrect : CLASSES.matrixWrong,
        );
        cell.title = STATS_TEXT.confusionLine(
          formatKey(expected, labels),
          formatKey(typed, labels),
          count,
        );
        if (isCorrect) {
          cell.textContent = String(count);
        } else {
          // Wrong cells open the list of the keystrokes behind them
          const button = createElement("button", {
            type: "button",
            className: CLASSES.matrixCellButton,
            textContent: String(count),
          });
          button.dataset.expected = expected;
          button.dataset.typed = typed;
          button.setAttribute("aria-pressed", "false");
          button.setAttribute("aria-label", cell.title);
          cell.append(button);
        }
        return cell;
      }),
    ]);
  });

  container.replaceChildren(
    createElement("table", {}, [
      createElement("thead", {}, [headerRow]),
      createElement("tbody", {}, bodyRows),
    ]),
  );
}

// Local time as YYYY-MM-DD HH:MM
function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function renderAuxShape(file) {
  if (!file) return [];
  return [
    createElement("img", {
      className: CLASSES.entryShape,
      src: auxSvgUrl(file),
      alt: file,
      decoding: "async",
    }),
  ];
}

// The quest as the learner saw it: a radical or character glyph, or the
// 字例 image (輔助字形 mode, and 單字 quests drawn from a 字例 SVG)
function renderQuestCell(entry) {
  if (entry.mode === "aux" || /\.svg$/i.test(entry.quest || "")) {
    return createElement("td", {}, renderAuxShape(entry.quest));
  }
  return createElement("td", {
    className: CLASSES.entryGlyph,
    textContent: entry.quest || "",
  });
}

function renderConfusionEntries(section, log, expected, typed, labels) {
  const entries = findConfusionEntries(log, expected, typed);
  const title = section.querySelector(SELECTORS.confusionEntriesTitle);
  const body = section.querySelector("tbody");
  title.textContent = STATS_TEXT.entriesTitle(
    formatKey(expected, labels),
    formatKey(typed, labels),
    entries.length,
  );
  body.replaceChildren(
    ...entries.map((entry) =>
      createElement("tr", {}, [
        createElement("td", {
          textContent: entry.timestamp ? formatTimestamp(entry.timestamp) : "",
        }),
        createElement("td", {
          textContent: STATS_TEXT.modeNames[entry.mode] || entry.mode,
        }),
        renderQuestCell(entry),
        createElement("td", {}, renderAuxShape(entry.auxForm)),
      ]),
    ),
  );
  section.hidden = false;
}

function bindMatrixClicks(dialog, log, labels) {
  const matrixWrapper = dialog.querySelector(SELECTORS.statsMatrix);
  const section = dialog.querySelector(SELECTORS.confusionEntries);
  if (!matrixWrapper || !section) return;
  section.hidden = true;
  // Property handler so re-rendering replaces it instead of stacking
  matrixWrapper.onclick = (event) => {
    const button = event.target.closest(`.${CLASSES.matrixCellButton}`);
    if (!button) return;
    const wasPressed = button.getAttribute("aria-pressed") === "true";
    for (const pressed of matrixWrapper.querySelectorAll(
      '[aria-pressed="true"]',
    )) {
      pressed.setAttribute("aria-pressed", "false");
    }
    if (wasPressed) {
      section.hidden = true;
      return;
    }
    button.setAttribute("aria-pressed", "true");
    const { expected, typed } = button.dataset;
    renderConfusionEntries(section, log, expected, typed, labels);
    section.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
}

/**
 * Fill the stats dialog from the current keystroke log.
 * @param {Object<string,string>} labels key → radical glyph
 */
export function renderStats(labels) {
  const dialog = document.querySelector(SELECTORS.statsDialog);
  if (!dialog) return;
  const log = getKeystrokeLog();
  const matrix = buildConfusionMatrix(log);
  const summary = dialog.querySelector(SELECTORS.statsSummary);
  const topList = dialog.querySelector(SELECTORS.statsTopConfusions);
  const matrixWrapper = dialog.querySelector(SELECTORS.statsMatrix);
  const emptyNote = dialog.querySelector(SELECTORS.statsEmpty);

  if (emptyNote) emptyNote.hidden = log.length > 0;
  if (summary) renderSummary(summary, summarizeAccuracy(log));
  if (topList) renderTopConfusions(topList, findTopConfusions(matrix), labels);
  if (matrixWrapper) renderMatrix(matrixWrapper, matrix, labels);
  bindMatrixClicks(dialog, log, labels);
}
