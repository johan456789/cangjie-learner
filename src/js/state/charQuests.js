// 單字 quests: the 字例 of the 輔助字形 tables, each shown as its SVG with
// every component coloured once its key is typed right

/**
 * One quest per distinct 字例. A 字例 listed under several 輔助字形 is the same
 * quest when its character, code and per-key 輔助字形 agree; the first file
 * in table order stands for it, so its id never changes. Same-character
 * 字例 written differently (冎 and 冎（大陸寫法）) pair other forms and stay apart.
 *
 * @param {Object<string, {char:string, code:string, slots:{form:string|null}[]}>} formSlots
 *   aux_form_slots.json, in table order
 * @param {Object<string, {code:string, groups:Object, regions:Array}>} componentLabels
 *   component_labels.json
 * @returns {{id:string, char:string, code:string, forms:(string|null)[], label:{groups:Object, regions:Array}}[]}
 *   id is the 字例 SVG file name
 */
export function buildCharQuests(formSlots, componentLabels) {
  const quests = [];
  const seen = new Set();
  for (const [file, pairing] of Object.entries(formSlots || {})) {
    const label = (componentLabels || {})[file];
    const code = pairing?.code || "";
    const forms = (pairing?.slots || []).map((slot) => slot.form ?? null);
    // Without a segmentation of the same code the components cannot be coloured
    if (!code || !label || label.code !== code || forms.length !== code.length) continue;
    const key = [pairing.char, code, ...forms].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    quests.push({
      id: file,
      char: pairing.char,
      code: code,
      forms: forms,
      label: { groups: label.groups || {}, regions: label.regions || [] },
    });
  }
  return quests;
}

/**
 * Colour of a component of the quest glyph. Components start pending; each
 * one takes its key's colour once typed right, and the component of the
 * first wrong key turns the mistake colour.
 *
 * @param {number|null} slot code key the component belongs to; null when unassigned
 * @param {{rightCount:number, wrongAt:number|null}} progress
 * @param {{keys:string[], pending:string, wrong:string}} colors
 * @returns {string}
 */
export function colorOfGlyphSlot(slot, { rightCount, wrongAt }, colors) {
  if (slot === null || slot === undefined) return colors.pending;
  if (slot === wrongAt) return colors.wrong;
  if (slot < rightCount) return colors.keys[slot % colors.keys.length];
  return colors.pending;
}
