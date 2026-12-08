// Aux SVG source: resolves an auxiliary-form SVG file name to an image URL,
// served from the bundled SVGs when loaded, otherwise from the file itself

import { AUX_BASE_PATH } from "../constants.js";

const svgTextByFile = new Map();
const objectUrlByFile = new Map();

/**
 * @param {Record<string, string>} bundle SVG markup keyed by file name
 */
export function setAuxSvgBundle(bundle) {
  for (const [file, svgText] of Object.entries(bundle || {})) {
    svgTextByFile.set(file, svgText);
  }
}

/**
 * @param {string} file e.g. "cjem-a0-1.svg"
 * @returns {string}
 */
export function auxSvgUrl(file) {
  const cachedUrl = objectUrlByFile.get(file);
  if (cachedUrl) return cachedUrl;
  const svgText = svgTextByFile.get(file);
  if (svgText === undefined) return AUX_BASE_PATH + file;
  const url = URL.createObjectURL(
    new Blob([svgText], { type: "image/svg+xml" })
  );
  objectUrlByFile.set(file, url);
  return url;
}

/**
 * The SVG markup itself, for drawing it inline (e.g. to colour its parts)
 * @param {string} file
 * @returns {Promise<string>}
 */
export async function auxSvgText(file) {
  if (!svgTextByFile.has(file)) {
    const response = await fetch(AUX_BASE_PATH + file);
    if (!response.ok) throw new Error(`Cannot load ${file}`);
    svgTextByFile.set(file, await response.text());
  }
  return svgTextByFile.get(file);
}
