import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildFormsByChar,
  buildFormPlaces,
  findCharMistakeHint,
  isCharMistakeHintShown,
} from "../src/js/state/charMistakeHint.js";

const readJson = (path) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url)));

const slot = (form) => ({ form, source: "match" });

const formSlots = {
  "cjem-a0-1.svg": { char: "明", code: "ab", slots: [slot("a0.svg"), slot("b0.svg")] },
  "cjem-a0-9.svg": { char: "明", code: "ab", slots: [slot("a1.svg"), slot("b1.svg")] },
  "cjem-b0-1.svg": { char: "朋", code: "bb", slots: [slot("b0.svg"), slot("b2.svg")] },
};

const letterToRows = {
  a: {
    rows: [
      { fuzhu_zixing: [{ file: "a0.svg" }, { file: "a1.svg" }], shuo_ming: "日" },
    ],
  },
  b: {
    rows: [
      { fuzhu_zixing: [{ file: "b0.svg" }], shuo_ming: "月" },
      { fuzhu_zixing: [{ file: "b2.svg" }, { file: "b0.svg" }], shuo_ming: "again" },
    ],
  },
};

describe("buildFormsByChar", () => {
  it("lists the form of each code key, keeping a character's first 字例", () => {
    expect(buildFormsByChar(formSlots)).toEqual({
      明: ["a0.svg", "b0.svg"],
      朋: ["b0.svg", "b2.svg"],
    });
  });

  it("tolerates missing data", () => {
    expect(buildFormsByChar(undefined)).toEqual({});
    expect(buildFormsByChar({ x: null, y: { code: "a" } })).toEqual({});
  });
});

describe("buildFormPlaces", () => {
  it("places each form in its row, the first row winning", () => {
    const places = buildFormPlaces(letterToRows);
    expect(places["a1.svg"]).toEqual({
      fuzhuFiles: ["a0.svg", "a1.svg"],
      fuzhuIndex: 1,
      shuoMingHtml: "日",
    });
    expect(places["b0.svg"].shuoMingHtml).toBe("月");
    expect(places["b2.svg"]).toMatchObject({ fuzhuIndex: 0, shuoMingHtml: "again" });
  });
});

describe("findCharMistakeHint", () => {
  const data = {
    formsByChar: buildFormsByChar(formSlots),
    formPlaces: buildFormPlaces(letterToRows),
  };

  it("gives the form of the key that was typed wrong", () => {
    const hint = findCharMistakeHint({ ...data, input: "ax", mistakeIndex: 1, character: "明" });
    expect(hint.form).toBe("b0.svg");
    expect(hint.typedKey).toBe("x");
    expect(hint.place.shuoMingHtml).toBe("月");
  });

  it("is null without a mistake", () => {
    expect(findCharMistakeHint({ ...data, input: "ab", mistakeIndex: 2, character: "明" })).toBeNull();
    expect(findCharMistakeHint({ ...data, input: "", mistakeIndex: 0, character: "明" })).toBeNull();
  });

  it("is null without pairing data for the character or the key", () => {
    expect(findCharMistakeHint({ ...data, input: "x", mistakeIndex: 0, character: "日" })).toBeNull();
    // A key past the paired slots, e.g. typing on after the code is complete
    expect(findCharMistakeHint({ ...data, input: "abx", mistakeIndex: 2, character: "明" })).toBeNull();
  });
});

describe("isCharMistakeHintShown", () => {
  const hint = { form: "b0.svg" };

  it("shows any mistake while the code is visible", () => {
    expect(isCharMistakeHintShown({ hint, similarFormCount: 0, isCodeHidden: false })).toBe(true);
    expect(isCharMistakeHintShown({ hint, similarFormCount: 2, isCodeHidden: false })).toBe(true);
  });

  it("with the code hidden, shows only a 相近字形辨析 pair", () => {
    expect(isCharMistakeHintShown({ hint, similarFormCount: 0, isCodeHidden: true })).toBe(false);
    expect(isCharMistakeHintShown({ hint, similarFormCount: 2, isCodeHidden: true })).toBe(true);
  });

  it("never shows without a hint", () => {
    expect(isCharMistakeHintShown({ hint: null, similarFormCount: 2, isCodeHidden: false })).toBe(false);
  });
});

describe("the pairing data", () => {
  const pairings = readJson("../experiment/aux_form_slots.json");
  const places = buildFormPlaces(readJson("../experiment/auxiliary_forms.json"));

  it("pairs every code key but 難 with a 輔助字形 the aux panel can show", () => {
    for (const entry of Object.values(pairings)) {
      expect(entry.slots.length, entry.char).toBe(entry.code.length);
      entry.slots.forEach(({ form }, position) => {
        // 難 (x) has no 輔助字形, so its key is paired with nothing
        if (entry.code[position] === "x" && form === null) return;
        expect(places[form], `${entry.char} ${form}`).toBeDefined();
      });
    }
  });
});
