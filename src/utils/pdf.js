import { exportCanvas } from './exportImage';
import { jsPDF } from 'jspdf';
import { pickPageBreaks } from './pdfBreaks';

// Elements that must never be split across two PDF pages: table rows, lines
// of text, list items, pictures, and anything marked data-pdf-keep (e.g. a
// summary box). Larger containers (a whole table, a section) may still
// continue onto the next page, but only between these.
const KEEP_WHOLE = 'tr, h1, h2, h3, h4, h5, h6, p, li, img, svg, [data-pdf-keep]';

// Rasterizes a DOM node (e.g. an on-screen invoice layout) into a multi-page
// A4 PDF and triggers a download. Pages are cut in the gaps between rows and
// blocks (see pickPageBreaks), never through a line of text.
export async function downloadNodeAsPdf(node, filename) {
  const canvas = await exportCanvas(node, { pixelRatio: 2, backgroundColor: '#ffffff' });

  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidthPt = pdf.internal.pageSize.getWidth();
  const pageHeightPt = pdf.internal.pageSize.getHeight();
  const marginYPt = 10 * (72 / 25.4);
  const ptPerCanvasPx = pageWidthPt / canvas.width;
  const pageCanvasPx = (pageHeightPt - 2 * marginYPt) / ptPerCanvasPx;

  const nodeRect = node.getBoundingClientRect();
  const scale = canvas.width / nodeRect.width;
  const blocks = [...node.querySelectorAll(KEEP_WHOLE)].map((el) => {
    const r = el.getBoundingClientRect();
    return { top: (r.top - nodeRect.top) * scale, bottom: (r.bottom - nodeRect.top) * scale };
  });
  const breaks = pickPageBreaks(canvas.height, pageCanvasPx, blocks);

  for (let i = 0; i < breaks.length - 1; i += 1) {
    const sliceTop = Math.round(breaks[i]);
    const sliceHeight = Math.max(1, Math.round(breaks[i + 1]) - sliceTop);
    const slice = document.createElement('canvas');
    slice.width = canvas.width;
    slice.height = sliceHeight;
    const ctx = slice.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, slice.width, slice.height);
    ctx.drawImage(canvas, 0, -sliceTop);

    if (i > 0) pdf.addPage();
    // The first page starts at the very top: the layout's own padding is its
    // top margin there, as before.
    const y = i === 0 ? 0 : marginYPt;
    pdf.addImage(slice.toDataURL('image/png'), 'PNG', 0, y, pageWidthPt, sliceHeight * ptPerCanvasPx);
  }

  pdf.save(filename);
}

// One PDF page per already-rasterized canvas, in order — unlike
// downloadNodeAsPdf's height-slicing, no slicing is needed here because each
// canvas already IS one page's content (e.g. a preview swapped page-by-page
// and captured once per page, so the PDF matches the on-screen preview
// exactly). Each canvas is scaled to the page width, same math as
// downloadNodeAsPdf.
export async function downloadPagesAsPdf(canvases, filename) {
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth();

  canvases.forEach((canvas, i) => {
    if (i > 0) pdf.addPage();
    const imgWidth = pageWidth;
    const imgHeight = (canvas.height * imgWidth) / canvas.width;
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, imgWidth, imgHeight);
  });

  pdf.save(filename);
}

// Rasterizes a tall container ONCE, then slices the resulting canvas into
// PDF pages at item boundaries instead of at a fixed pixel height — used for
// a stack of independent, same-width blocks (e.g. one printable score sheet
// per match) where naively slicing by page height could cut a block in half
// across two pages. `itemNodes` must be DOM nodes inside `containerNode`, in
// visual top-to-bottom order; each is measured, then packed greedily so a
// page holds as many whole items as fit — the multi-item-per-page packing is
// the whole point (saving paper), not an edge case to avoid.
export async function downloadGroupedNodesAsPdf({ containerNode, itemNodes, filename, marginMm = 12, pageFormat = 'a4' }) {
  const pdf = new jsPDF({ unit: 'pt', format: pageFormat });
  const pageWidthPt = pdf.internal.pageSize.getWidth();
  const pageHeightPt = pdf.internal.pageSize.getHeight();
  const marginPt = marginMm * (72 / 25.4);
  const contentWidthPt = pageWidthPt - 2 * marginPt;
  const contentHeightPt = pageHeightPt - 2 * marginPt;

  const canvas = await exportCanvas(containerNode, { pixelRatio: 2, backgroundColor: '#ffffff' });
  const containerRect = containerNode.getBoundingClientRect();
  const scale = canvas.width / containerRect.width; // matches pixelRatio, derived rather than assumed
  const ptPerCanvasPx = contentWidthPt / canvas.width;
  const maxPageCanvasPx = contentHeightPt / ptPerCanvasPx;

  const items = itemNodes.map((node) => {
    const r = node.getBoundingClientRect();
    return { top: (r.top - containerRect.top) * scale, height: r.height * scale };
  });

  const pages = [];
  let current = [];
  let currentHeight = 0;
  items.forEach((item) => {
    // A lone item taller than a full page still gets its own page (never
    // silently dropped) even though it will overflow that page slightly.
    if (current.length > 0 && currentHeight + item.height > maxPageCanvasPx) {
      pages.push(current);
      current = [];
      currentHeight = 0;
    }
    current.push(item);
    currentHeight += item.height;
  });
  if (current.length > 0) pages.push(current);

  pages.forEach((group, i) => {
    if (i > 0) pdf.addPage();
    const sliceTop = group[0].top;
    const sliceHeight = Math.min(canvas.height - sliceTop, group[group.length - 1].top + group[group.length - 1].height - sliceTop);

    // Same reveal-a-slice-of-the-full-image trick as downloadNodeAsPdf above,
    // just with a variable, content-aware slice height per page instead of a
    // fixed one.
    const sliceCanvas = document.createElement('canvas');
    sliceCanvas.width = canvas.width;
    sliceCanvas.height = Math.max(1, Math.ceil(sliceHeight));
    sliceCanvas.getContext('2d').drawImage(canvas, 0, -sliceTop);

    const imgHeightPt = sliceHeight * ptPerCanvasPx;
    pdf.addImage(sliceCanvas.toDataURL('image/png'), 'PNG', marginPt, marginPt, contentWidthPt, imgHeightPt);
  });

  pdf.save(filename);
}
