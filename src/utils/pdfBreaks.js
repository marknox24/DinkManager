// Picks where a tall rendered page is cut into PDF pages, so no row, line of
// text or small box is split across two pages.
//
// blocks: [{ top, bottom }] of the elements that must stay whole, in the same
// units as totalHeight and pageHeight (canvas pixels). A cut at y is safe when
// no block has top < y < bottom. Each page ends at the lowest safe y that
// fits; if none fits in the lower part of the page (minFill), the page is cut
// at its full height, so one huge element can never stop the export.
export function pickPageBreaks(totalHeight, pageHeight, blocks, minFill = 0.5) {
  const total = Math.max(0, totalHeight);
  if (!(pageHeight > 0) || total <= pageHeight) return [0, total];

  const sorted = blocks
    .filter((b) => b && b.bottom > b.top && b.bottom - b.top < pageHeight)
    .map((b) => ({ top: Math.max(0, b.top), bottom: Math.min(total, b.bottom) }));

  const isSafe = (y) => !sorted.some((b) => b.top < y && y < b.bottom);
  const candidates = [...new Set(sorted.flatMap((b) => [b.top, b.bottom]))].sort((a, b) => a - b);

  const breaks = [0];
  let start = 0;
  while (total - start > pageHeight) {
    const limit = start + pageHeight;
    const floor = start + pageHeight * minFill;
    let cut = limit;
    if (!isSafe(limit)) {
      for (let i = candidates.length - 1; i >= 0; i -= 1) {
        const y = candidates[i];
        if (y > limit) continue;
        if (y < floor) break;
        if (isSafe(y)) {
          cut = y;
          break;
        }
      }
    }
    breaks.push(cut);
    start = cut;
  }
  breaks.push(total);
  return breaks;
}
