// 單字 mistake hint: which 輔助字形 the wrong key should have been, and
// whether showing it is allowed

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
 * character. Null without a mistake or without a form for that key.
 *
 * @param {{input:string, mistakeIndex:number, forms:(string|null)[],
 *   formPlaces:Object<string,Object>}} args forms: the quest's form per key
 */
export function findCharMistakeHint({ input, mistakeIndex, forms, formPlaces }) {
  if (mistakeIndex >= input.length) return null;
  const form = (forms || [])[mistakeIndex];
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
