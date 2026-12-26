// Sizing for the venue TV, where nobody can scroll: everything has to fit
// the space it's given, as large as it can be.

// Columns and text size for `count` cards filling width x height. Tries every
// column count and keeps the one with the largest text. `lines` is how many
// lines of text a card needs (a doubles name may take two).
export function boardLayout({ count, width, height, lines = 5, gap = 16, maxFont = 34, minFont = 11 }) {
  if (!count || !(width > 0) || !(height > 0)) return { cols: 1, font: minFont };
  let best = { cols: 1, font: 0 };
  for (let cols = 1; cols <= Math.min(8, count); cols++) {
    const rows = Math.ceil(count / cols);
    const w = (width - gap * (cols - 1)) / cols;
    const h = (height - gap * (rows - 1)) / rows;
    const font = Math.min(w / 17, h / (lines * 1.35), maxFont);
    // A tie (both at the largest size) goes to more columns: fewer, fuller rows.
    if (font >= best.font) best = { cols, font };
  }
  return { cols: best.cols, font: Math.max(minFont, Math.floor(best.font * 10) / 10) };
}

// How much to scale a bracket so its whole height fits, without getting
// narrower than it can be drawn (minWidth, before scaling).
export function fitScale({ width, height, contentHeight, minWidth, max = 1.7 }) {
  if (!(width > 0) || !(height > 0) || !(contentHeight > 0)) return 1;
  return Math.min(max, height / contentHeight, width / Math.max(1, minWidth));
}

// A name for one line on the TV: whole when it fits, otherwise first name and
// last initial of each player ("Maria V. & Alexandra C."), so neither partner
// is cut off (the initial never wraps away from its name). A team name that isn't a pair is left for the box to shorten.
export function tvName(label, max = 26) {
  if (!label || label.length <= max || !label.includes('&')) return label;
  return label
    .split('&')
    .map((p) => p.trim().split(/\s+/).filter(Boolean))
    .filter((w) => w.length)
    .map((w) => (w.length > 1 ? `${w[0]}\u00A0${w[w.length - 1][0].toUpperCase()}.` : w[0]))
    .join(' & ');
}
