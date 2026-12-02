// Stats dialog: accuracy per mode, top confusions and the confusion matrix
import { SELECTORS, CLASSES, STATS_TEXT } from "../constants.js";
import {
  getKeystrokeLog,
  buildConfusionMatrix,
  summarizeAccuracy,
  findTopConfusions,
  CANGJIE_KEYS,
} from "../state/keystrokeLog.js";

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
    const { total, correct } = summary[mode];
    return createElement("div", { className: CLASSES.statsCard }, [
      createElement("div", {
        className: CLASSES.statsCardLabel,
        textContent: STATS_TEXT.modeNames[mode],
      }),
      createElement("div", {
        className: CLASSES.statsCardValue,
        textContent: formatPercent(correct / total),
      }),
      createElement("div", {
        className: CLASSES.statsCardNote,
        textContent: STATS_TEXT.keystrokeCount(total),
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
    ...confusions.map(({ expected, typed, count, share }) =>
      createElement("li", {
        textContent: STATS_TEXT.confusionLine(
          formatKey(expected, labels),
          formatKey(typed, labels),
          count,
          formatPercent(share),
        ),
      }),
    ),
  );
}

function renderMatrix(container, matrix, labels) {
  // Only rows with data: an all-zero row says nothing
  const rowKeys = CANGJIE_KEYS.filter((key) =>
    Object.values(matrix[key]).some((count) => count > 0),
  );
  if (rowKeys.length === 0) {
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

  const bodyRows = rowKeys.map((expected) => {
    const row = matrix[expected];
    const rowTotal = Object.values(row).reduce((sum, n) => sum + n, 0);
    return createElement("tr", {}, [
      createElement("th", {
        scope: "row",
        textContent: formatKey(expected, labels),
      }),
      ...CANGJIE_KEYS.map((typed) => {
        const count = row[typed];
        const cell = createElement("td", {
          textContent: count > 0 ? String(count) : "",
        });
        if (count > 0) {
          const share = count / rowTotal;
          cell.style.setProperty("--share", share.toFixed(3));
          // Dark shades need light text to stay readable
          if (share > 0.55) cell.style.color = "white";
          cell.classList.add(
            typed === expected ? CLASSES.matrixCorrect : CLASSES.matrixWrong,
          );
          cell.title = STATS_TEXT.confusionLine(
            formatKey(expected, labels),
            formatKey(typed, labels),
            count,
            formatPercent(share),
          );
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
}
