import { describe, it, expect, beforeEach } from "vitest";
import {
  recordKeystroke,
  getKeystrokeLog,
  clearKeystrokeLog,
  buildConfusionMatrix,
  summarizeAccuracy,
  createAttemptId,
  findTopConfusions,
  findConfusionEntries,
  MAX_LOG_ENTRIES,
  CANGJIE_KEYS,
} from "../src/js/state/keystrokeLog.js";

function keystroke(overrides = {}) {
  return {
    mode: "radical",
    category: "philosophy",
    quest: "日",
    code: "a",
    position: 0,
    expected: "a",
    typed: "a",
    isCorrect: true,
    ...overrides,
  };
}

describe("keystrokeLog", () => {
  beforeEach(() => clearKeystrokeLog());

  it("records keystrokes with a timestamp, oldest first", () => {
    recordKeystroke(keystroke());
    recordKeystroke(keystroke({ typed: "b", isCorrect: false }));
    const log = getKeystrokeLog();
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject(keystroke());
    expect(log[1].typed).toBe("b");
    expect(typeof log[0].timestamp).toBe("number");
  });

  it("ignores incomplete keystrokes", () => {
    expect(recordKeystroke(null)).toBeNull();
    expect(recordKeystroke(keystroke({ typed: "" }))).toBeNull();
    expect(getKeystrokeLog()).toHaveLength(0);
  });

  it("keeps only the newest MAX_LOG_ENTRIES entries", () => {
    for (let i = 0; i < MAX_LOG_ENTRIES + 5; i++) {
      recordKeystroke(keystroke({ position: i }));
    }
    const log = getKeystrokeLog();
    expect(log).toHaveLength(MAX_LOG_ENTRIES);
    expect(log[0].position).toBe(5);
  });

  it("returns a copy of the log", () => {
    recordKeystroke(keystroke());
    getKeystrokeLog().pop();
    expect(getKeystrokeLog()).toHaveLength(1);
  });

  it("builds a confusion matrix from radical and aux keystrokes only", () => {
    recordKeystroke(keystroke());
    recordKeystroke(keystroke({ typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "aux", typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "char", typed: "c", isCorrect: false }));
    const matrix = buildConfusionMatrix();
    expect(Object.keys(matrix)).toEqual(CANGJIE_KEYS);
    expect(matrix.a.a).toBe(1);
    expect(matrix.a.b).toBe(2);
    expect(matrix.a.c).toBe(0);
  });

  it("creates increasing attempt IDs, even within one millisecond", () => {
    const ids = [createAttemptId(), createAttemptId(), createAttemptId()];
    expect(ids[1]).toBeGreaterThan(ids[0]);
    expect(ids[2]).toBeGreaterThan(ids[1]);
  });

  it("summarizes accuracy per mode", () => {
    recordKeystroke(keystroke());
    recordKeystroke(keystroke({ typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "char" }));
    expect(summarizeAccuracy()).toEqual({
      radical: { total: 2, correct: 1 },
      char: { total: 1, correct: 1 },
    });
  });

  it("finds the most frequent confusions with their share", () => {
    recordKeystroke(keystroke());
    recordKeystroke(keystroke({ typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ typed: "c", isCorrect: false }));
    recordKeystroke(
      keystroke({ expected: "d", typed: "e", code: "d", isCorrect: false }),
    );
    const top = findTopConfusions(buildConfusionMatrix(), 2);
    expect(top).toEqual([
      { expected: "a", typed: "b", count: 2, share: 0.5 },
      { expected: "d", typed: "e", count: 1, share: 1 },
    ]);
  });

  it("lists the keystrokes behind a matrix cell, newest first", () => {
    recordKeystroke(
      keystroke({ typed: "b", quest: "first", isCorrect: false }),
    );
    recordKeystroke(keystroke());
    recordKeystroke(
      keystroke({ mode: "char", typed: "b", quest: "char", isCorrect: false }),
    );
    recordKeystroke(
      keystroke({ typed: "b", quest: "second", isCorrect: false }),
    );
    const entries = findConfusionEntries(getKeystrokeLog(), "a", "b");
    expect(entries.map((entry) => entry.quest)).toEqual(["second", "first"]);
  });

  it("can include other modes", () => {
    recordKeystroke(keystroke({ mode: "char", typed: "c", isCorrect: false }));
    const matrix = buildConfusionMatrix(getKeystrokeLog(), { modes: ["char"] });
    expect(matrix.a.c).toBe(1);
  });
});
