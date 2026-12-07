// Glyph geometry for the 輔助字形 example SVGs: turns an Illustrator export
// into "contour groups" (an outer outline plus the holes inside it), and
// renders a group/region labelling as coloured SVG.
//
// Shared by the labelling tools in experiment/component-labeler and the
// 單字 quest, which colours each component as its key is typed.

const SVG_NS = "http://www.w3.org/2000/svg";
const BLACK_FILLS = new Set(["", "#000", "#000000", "black", "none"]);

/**
 * Read the fill that each CSS class in the SVG's <style> sets
 * @param {Document} doc
 * @returns {Map<string, string>}
 */
function readClassFills(doc) {
  const fillByClass = new Map();
  for (const style of doc.querySelectorAll("style")) {
    for (const rule of style.textContent.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) {
      const fill = /fill\s*:\s*([^;]+)/.exec(rule[2]);
      if (fill) fillByClass.set(rule[1], fill[1].trim());
    }
  }
  return fillByClass;
}

function shapeToPathData(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === "path") return el.getAttribute("d") || "";
  if (tag === "polygon" || tag === "polyline") {
    const numbers = (el.getAttribute("points") || "").trim().split(/[\s,]+/);
    const pairs = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      pairs.push(`${numbers[i]},${numbers[i + 1]}`);
    }
    return `M${pairs.join("L")}Z`;
  }
  if (tag === "rect") {
    const x = Number(el.getAttribute("x") || 0);
    const y = Number(el.getAttribute("y") || 0);
    const w = Number(el.getAttribute("width") || 0);
    const h = Number(el.getAttribute("height") || 0);
    return `M${x},${y}h${w}v${h}h${-w}Z`;
  }
  return "";
}

/**
 * Split a path into its subpaths. The example SVGs only start subpaths with
 * an absolute M, so splitting there keeps every subpath self-contained.
 * @param {string} pathData
 * @returns {string[]}
 */
function splitSubpaths(pathData) {
  return pathData.split(/(?=M)/).filter((part) => part.trim());
}

/**
 * Parse an example SVG into contour groups.
 *
 * Each group is one outer contour plus the holes directly inside it, so a
 * group can be filled on its own without filling its counters (the inside
 * of 口, 日, ...). Holes are found by containment: a contour inside an odd
 * number of others is a hole of the innermost one around it.
 *
 * Needs a live document, because containment uses SVGGeometryElement.isPointInFill.
 *
 * @param {string} svgText
 * @returns {{viewBox: string, groups: {d: string, isHighlight: boolean, bbox: DOMRect}[]}}
 */
export function parseGlyph(svgText) {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const root = doc.documentElement;
  const viewBox = root.getAttribute("viewBox") || "0 0 150 150";
  const fillByClass = readClassFills(doc);

  const contours = [];
  for (const el of root.querySelectorAll("path, polygon, polyline, rect")) {
    const classFill = (el.getAttribute("class") || "")
      .split(/\s+/)
      .map((name) => fillByClass.get(name))
      .find(Boolean);
    const fill = (el.getAttribute("fill") || classFill || "").toLowerCase();
    const transform = el.getAttribute("transform") || "";
    for (const d of splitSubpaths(shapeToPathData(el))) {
      contours.push({ d, transform, isHighlight: !BLACK_FILLS.has(fill) });
    }
  }

  // Measure in a hidden live SVG
  const probe = document.createElementNS(SVG_NS, "svg");
  probe.setAttribute("viewBox", viewBox);
  probe.style.cssText = "position:absolute;width:0;height:0;visibility:hidden";
  document.body.append(probe);
  const elements = contours.map((contour) => {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", contour.d);
    if (contour.transform) path.setAttribute("transform", contour.transform);
    probe.append(path);
    return path;
  });

  // Sample a few points on each outline; a contour is inside another when
  // most of its samples are in the other's fill
  const samplesOf = elements.map((path) => {
    const length = path.getTotalLength();
    return [0, 0.25, 0.5, 0.75].map((t) => path.getPointAtLength(length * t));
  });
  const contains = (outer, inner) => {
    if (outer === inner) return false;
    const inside = samplesOf[inner].filter((point) =>
      elements[outer].isPointInFill(point)
    ).length;
    return inside >= 3;
  };

  const containersOf = elements.map((_, inner) =>
    elements.map((_, outer) => outer).filter((outer) => contains(outer, inner))
  );
  const depthOf = containersOf.map((containers) => containers.length);
  const bboxOf = elements.map((path) => path.getBBox());
  probe.remove();

  const groupIndexOfContour = new Map();
  const groups = [];
  contours.forEach((contour, index) => {
    if (depthOf[index] % 2 !== 0) return;
    groupIndexOfContour.set(index, groups.length);
    groups.push({
      d: contour.d,
      transform: contour.transform,
      isHighlight: contour.isHighlight,
      bbox: bboxOf[index],
    });
  });
  contours.forEach((contour, index) => {
    if (depthOf[index] % 2 === 0) return;
    const parent = containersOf[index].find(
      (outer) => depthOf[outer] === depthOf[index] - 1
    );
    const group = groups[groupIndexOfContour.get(parent)];
    if (group) group.d += contour.d;
  });

  return { viewBox, groups };
}

/**
 * Colour of a group under a label, before regions are applied
 * @param {Object} label
 * @param {number} groupIndex
 * @returns {number|null} code slot, or null when unassigned
 */
export function slotOfGroup(label, groupIndex) {
  const slot = label?.groups?.[groupIndex];
  return Number.isInteger(slot) ? slot : null;
}

/**
 * Inner SVG markup for a labelled glyph: groups filled by their slot, then
 * each region repaints every group clipped to its polygon in its slot colour.
 * Later regions win over earlier ones.
 *
 * @param {{groups: {d: string, transform?: string}[]}} glyph
 * @param {Object} label {groups: {index: slot}, regions: [{slot, points}]}
 * @param {(slot: number|null) => string} colorOfSlot
 * @param {string} idPrefix unique per rendered SVG, for clipPath ids
 * @returns {string}
 */
export function renderLabelledGlyph(glyph, label, colorOfSlot, idPrefix) {
  const groupPath = (group, fill, extra = "") =>
    `<path d="${group.d}" fill="${fill}" fill-rule="evenodd"${
      group.transform ? ` transform="${group.transform}"` : ""
    }${extra}/>`;

  const base = glyph.groups
    .map((group, index) =>
      groupPath(group, colorOfSlot(slotOfGroup(label, index)), ` data-group="${index}"`)
    )
    .join("");

  const regions = label?.regions || [];
  const clipDefs = regions
    .map(
      (region, index) =>
        `<clipPath id="${idPrefix}-r${index}"><polygon points="${region.points
          .map((point) => point.join(","))
          .join(" ")}"/></clipPath>`
    )
    .join("");
  const regionFills = regions
    .map(
      (region, index) =>
        `<g clip-path="url(#${idPrefix}-r${index})" pointer-events="none">${glyph.groups
          .map((group) => groupPath(group, colorOfSlot(region.slot)))
          .join("")}</g>`
    )
    .join("");

  return `<defs>${clipDefs}</defs><g class="glyph-groups">${base}</g>${regionFills}`;
}
