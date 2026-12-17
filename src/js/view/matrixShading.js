// Shade for each confusion matrix cell. Green (correct) and red (wrong) cells
// are scaled separately, so the largest correct count is the darkest green and
// the largest wrong count is the darkest red. Log keeps the mid-range visible.

// Largest count on the diagonal (correct) and off the diagonal (wrong)
export function findMatrixMaxima(matrix, keys) {
  let correct = 0;
  let wrong = 0;
  for (const expected of keys) {
    for (const typed of keys) {
      const count = matrix[expected]?.[typed] ?? 0;
      if (expected === typed) {
        correct = Math.max(correct, count);
      } else {
        wrong = Math.max(wrong, count);
      }
    }
  }
  return { correct, wrong };
}

// 0..1 shade for one cell; 0 when there is nothing to scale against
export function computeCellShade(count, colourMax) {
  if (count <= 0 || colourMax <= 0) return 0;
  return Math.log1p(count) / Math.log1p(colourMax);
}
