// 單字 mistake hint: which 輔助字形 the wrong key should have been, and
// whether showing it is allowed

/** character → 輔助字形 file per code key; a 字例 shown twice has one entry */
export function buildFormsByChar(formSlots) {
  const formsByChar = {};
  for (const entry of Object.values(formSlots || {})) {
    if (!entry || !entry.char || formsByChar[entry.char]) continue;
    formsByChar[entry.char] = (entry.slots || []).map((slot) => slot.form);
  }
  return formsByChar;
}

/** 輔助字形 file → the table row it sits in, as the aux panel shows it */
export function buildFormPlaces(letterToRows) {
  const places = {};
  for (const def of Object.values(letterToRows || {})) {
    for (const row of def.rows || []) {
      const fuzhuFiles = (row.fuzhu_zixing || []).map((fuzhu) => fuzhu.file);
      fuzhuFiles.forEach((file, fuzhuIndex) => {
        places[file] ??= {
          fuzhuFiles: fuzhuFiles,
          fuzhuIndex: fuzhuIndex,
          shuoMingHtml: row.shuo_ming || "",
        };
      });
    }
  }
  return places;
}

/**
 * At the first wrong key, the 輔助字形 the right key stands for in this
 * character. Null without a mistake or without pairing data.
 *
 * @param {{input:string, mistakeIndex:number, character:string,
 *   formsByChar:Object<string,string[]>, formPlaces:Object<string,Object>}} args
 */
export function findCharMistakeHint({ input, mistakeIndex, character, formsByChar, formPlaces }) {
  if (mistakeIndex >= input.length) return null;
  const form = (formsByChar[character] || [])[mistakeIndex];
  const place = form && formPlaces[form];
  if (!place) return null;
  return { form: form, place: place, typedKey: input.charAt(mistakeIndex) };
}

/**
 * With the code hidden the hint would give the answer away, so it only shows
 * for a 相近字形辨析 pair: those are confusable, worth the spoiler.
 */
export function isCharMistakeHintShown({ hint, similarFormCount, isCodeHidden }) {
  if (!hint) return false;
  return !isCodeHidden || similarFormCount > 0;
}
