import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildCharQuests, colorOfGlyphSlot } from "../src/js/state/charQuests.js";

const readJson = (path) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url)));

const slot = (form) => ({ form, source: "match" });
const label = (code) => ({ code, groups: { 0: 0 }, regions: [] });

describe("buildCharQuests", () => {
  const formSlots = {
    "cjem-a0-1.svg": { char: "明", code: "ab", slots: [slot("a0.svg"), slot("b0.svg")] },
    "cjem-b0-3.svg": { char: "明", code: "ab", slots: [slot("a0.svg"), slot("b0.svg")] },
    "cjem-b19-1.svg": { char: "冎", code: "bb", slots: [slot("b19.svg"), slot("b2.svg")] },
    "cjem-b20-1.svg": { char: "冎", code: "bb", slots: [slot("b20.svg"), slot("b2.svg")] },
    "cjem-x0-1.svg": { char: "鼠", code: "hx", slots: [slot("h0.svg"), slot(null)] },
  };
  const labels = Object.fromEntries(
    Object.entries(formSlots).map(([file, pairing]) => [file, label(pairing.code)])
  );

  it("keeps the first file of a repeated 字例", () => {
    const ids = buildCharQuests(formSlots, labels).map((quest) => quest.id);
    expect(ids).toEqual(["cjem-a0-1.svg", "cjem-b19-1.svg", "cjem-b20-1.svg", "cjem-x0-1.svg"]);
  });

  it("carries the code, the form per key and the segmentation", () => {
    const [ming] = buildCharQuests(formSlots, labels);
    expect(ming).toEqual({
      id: "cjem-a0-1.svg",
      char: "明",
      code: "ab",
      forms: ["a0.svg", "b0.svg"],
      label: { groups: { 0: 0 }, regions: [] },
    });
  });

  it("skips a 字例 without a segmentation of the same code", () => {
    const ids = buildCharQuests(formSlots, { ...labels, "cjem-a0-1.svg": label("ak") })
      .map((quest) => quest.id);
    expect(ids[0]).toBe("cjem-b0-3.svg");
    const { "cjem-b19-1.svg": _, ...withoutLabel } = labels;
    expect(buildCharQuests(formSlots, withoutLabel).map((quest) => quest.id)).not.toContain(
      "cjem-b19-1.svg"
    );
  });

  it("makes 447 quests of the 505 字例", () => {
    const quests = buildCharQuests(
      readJson("../experiment/aux_form_slots.json"),
      readJson("../experiment/component_labels.json")
    );
    expect(quests).toHaveLength(447);
    expect(quests.filter((quest) => quest.char === "冎")).toHaveLength(2);
  });
});

describe("colorOfGlyphSlot", () => {
  const colors = { keys: ["k0", "k1", "k2"], pending: "pending", wrong: "wrong" };

  it("colours the keys typed right and leaves the rest pending", () => {
    const progress = { rightCount: 2, wrongAt: null };
    expect([0, 1, 2].map((slot) => colorOfGlyphSlot(slot, progress, colors))).toEqual([
      "k0", "k1", "pending",
    ]);
  });

  it("marks the component of the first wrong key", () => {
    const progress = { rightCount: 1, wrongAt: 1 };
    expect([0, 1, 2].map((slot) => colorOfGlyphSlot(slot, progress, colors))).toEqual([
      "k0", "wrong", "pending",
    ]);
  });

  it("keeps unassigned components pending", () => {
    expect(colorOfGlyphSlot(null, { rightCount: 5, wrongAt: null }, colors)).toBe("pending");
  });
});
