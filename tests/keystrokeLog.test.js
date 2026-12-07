import { describe, it, expect, beforeEach } from "vitest";
import {
  recordKeystroke,
  getKeystrokeLog,
  clearKeystrokeLog,
  buildConfusionMatrix,
  summarizeAccuracy,
  groupAttempts,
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

  it("builds a confusion matrix from radical, aux and char keystrokes", () => {
    recordKeystroke(keystroke());
    recordKeystroke(keystroke({ typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "aux", typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "char", typed: "c", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "other", typed: "d", isCorrect: false }));
    const matrix = buildConfusionMatrix();
    expect(Object.keys(matrix)).toEqual(CANGJIE_KEYS);
    expect(matrix.a.a).toBe(1);
    expect(matrix.a.b).toBe(2);
    expect(matrix.a.c).toBe(1);
    expect(matrix.a.d).toBe(0);
  });

  it("creates increasing attempt IDs, even within one millisecond", () => {
    const ids = [createAttemptId(), createAttemptId(), createAttemptId()];
    expect(ids[1]).toBeGreaterThan(ids[0]);
    expect(ids[2]).toBeGreaterThan(ids[1]);
  });

  it("groups keystrokes by attemptId", () => {
    recordKeystroke(keystroke({ attemptId: 1 }));
    recordKeystroke(keystroke({ attemptId: 2, typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ attemptId: 2 }));
    const attempts = groupAttempts();
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ isCompleted: true, hasMistake: false });
    expect(attempts[1]).toMatchObject({ isCompleted: true, hasMistake: true });
    expect(attempts[1].keystrokes).toHaveLength(2);
  });

  it("splits older entries without attemptId after each completing key", () => {
    // 日 right, then 日 again with a miss first
    recordKeystroke(keystroke({ mode: "char" }));
    recordKeystroke(keystroke({ mode: "char", typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "char" }));
    // 明 (ab): a, then b completes it
    const ming = { mode: "char", quest: "明", code: "ab" };
    recordKeystroke(keystroke({ ...ming }));
    recordKeystroke(
      keystroke({ ...ming, position: 1, expected: "b", typed: "b" }),
    );
    const attempts = groupAttempts();
    expect(attempts.map((a) => a.keystrokes.length)).toEqual([1, 2, 2]);
    expect(attempts.map((a) => a.hasMistake)).toEqual([false, true, false]);
  });

  it("splits older entries when the quest or mode changes", () => {
    recordKeystroke(
      keystroke({ mode: "char", code: "ab", typed: "c", isCorrect: false }),
    );
    recordKeystroke(
      keystroke({
        mode: "char",
        quest: "月",
        code: "b",
        expected: "b",
        typed: "b",
      }),
    );
    recordKeystroke(
      keystroke({ mode: "radical", typed: "c", isCorrect: false }),
    );
    expect(groupAttempts().map((a) => a.quest)).toEqual(["日", "月", "日"]);
    expect(groupAttempts()).toHaveLength(3);
  });

  it("summarizes first-try accuracy per mode in attempts", () => {
    // radical: right first time, then wrong-then-right
    recordKeystroke(keystroke({ attemptId: 1 }));
    recordKeystroke(keystroke({ attemptId: 2, typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ attemptId: 2 }));
    const ming = { mode: "char", quest: "明", code: "ab" };
    // char: abandoned after a wrong key counts as wrong
    recordKeystroke(
      keystroke({ ...ming, attemptId: 3, typed: "c", isCorrect: false }),
    );
    // char: abandoned with only correct keys is left out
    recordKeystroke(keystroke({ ...ming, attemptId: 4 }));
    // char: finished cleanly
    recordKeystroke(keystroke({ ...ming, attemptId: 5 }));
    recordKeystroke(
      keystroke({
        ...ming,
        attemptId: 5,
        position: 1,
        expected: "b",
        typed: "b",
      }),
    );
    expect(summarizeAccuracy()).toEqual({
      radical: { attempts: 2, correct: 1 },
      char: { attempts: 2, correct: 1 },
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
      keystroke({ mode: "other", typed: "b", quest: "other", isCorrect: false }),
    );
    recordKeystroke(
      keystroke({ mode: "char", typed: "b", quest: "明", isCorrect: false }),
    );
    recordKeystroke(
      keystroke({ typed: "b", quest: "second", isCorrect: false }),
    );
    const entries = findConfusionEntries(getKeystrokeLog(), "a", "b");
    expect(entries.map((entry) => entry.quest)).toEqual(["second", "明", "first"]);
  });

  it("can limit the matrix to some modes", () => {
    recordKeystroke(keystroke({ typed: "b", isCorrect: false }));
    recordKeystroke(keystroke({ mode: "char", typed: "c", isCorrect: false }));
    const matrix = buildConfusionMatrix(getKeystrokeLog(), { modes: ["char"] });
    expect(matrix.a.b).toBe(0);
    expect(matrix.a.c).toBe(1);
  });
});
