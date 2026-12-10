import { useEffect, useRef, useState } from 'react';
import { Check, Eraser } from 'lucide-react';

// A finger or stylus signature. Pointer events cover touch, pen and mouse
// alike; touch-action: none stops the page scrolling under the stroke. The
// canvas is drawn at the screen's pixel density so the line stays sharp,
// and exported as a PNG on a white background (a transparent one reads as
// black in some viewers).
// Exported at 1.5x the on-screen size at most: a 3x phone screen would
// otherwise send a needlessly large image over venue wifi.
function exportPng(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const scale = Math.min(1.5, window.devicePixelRatio || 1);
  if ((window.devicePixelRatio || 1) <= scale) return canvas.toDataURL('image/png');
  const out = document.createElement('canvas');
  out.width = Math.round(width * scale);
  out.height = Math.round(height * scale);
  out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

export default function SignaturePad({ signerName, onConfirm, onCancel }) {
  const canvasRef = useRef(null);
  const drawing = useRef(null);
  const [hasInk, setHasInk] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const setup = () => {
      const ratio = window.devicePixelRatio || 1;
      const { width, height } = canvas.getBoundingClientRect();
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const ctx = canvas.getContext('2d');
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#0f172a';
      setHasInk(false);
    };
    setup();
    // Turning the phone resizes the pad, which wipes it; better than a
    // stretched signature.
    window.addEventListener('resize', setup);
    return () => window.removeEventListener('resize', setup);
  }, []);

  const point = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerDown = (e) => {
    e.preventDefault();
    canvasRef.current.setPointerCapture(e.pointerId);
    const p = point(e);
    drawing.current = { last: p, mid: p };
    const ctx = canvasRef.current.getContext('2d');
    ctx.beginPath();
    ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fill();
    setHasInk(true);
  };

  const onPointerMove = (e) => {
    if (!drawing.current) return;
    e.preventDefault();
    const ctx = canvasRef.current.getContext('2d');
    // Each segment curves through the midpoints, so fast strokes stay smooth.
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events) {
      const p = point(ev);
      const { last, mid } = drawing.current;
      const nextMid = { x: (last.x + p.x) / 2, y: (last.y + p.y) / 2 };
      ctx.beginPath();
      ctx.moveTo(mid.x, mid.y);
      ctx.quadraticCurveTo(last.x, last.y, nextMid.x, nextMid.y);
      ctx.stroke();
      drawing.current = { last: p, mid: nextMid };
    }
  };

  const onPointerUp = () => {
    drawing.current = null;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas.getBoundingClientRect();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    setHasInk(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-xs font-bold uppercase tracking-wide text-ink-500">Signing as</p>
        <p className="font-display text-lg font-bold text-ink-900">{signerName}</p>
      </div>
      <div className="relative overflow-hidden rounded-2xl border-2 border-dashed border-ink-200 bg-white">
        <canvas
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          aria-label={`Signature pad for ${signerName}`}
          className="block h-52 w-full landscape:h-36 cursor-crosshair touch-none select-none sm:h-60"
        />
        <div className="pointer-events-none absolute inset-x-6 bottom-10 border-b border-ink-200" />
        {!hasInk && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm font-semibold text-ink-300">
            Sign here with your finger or stylus
          </span>
        )}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={clear}
          disabled={!hasInk}
          className="flex min-h-12 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-ink-200 bg-white px-2 text-[13px] font-bold text-ink-700 transition hover:bg-ink-50 disabled:opacity-40 sm:text-sm"
        >
          <Eraser size={14} className="shrink-0" /> Clear Signature
        </button>
        <button
          type="button"
          onClick={() => onConfirm(exportPng(canvasRef.current))}
          disabled={!hasInk}
          className="flex min-h-12 flex-[1.15] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-brand-600 px-2 text-[13px] font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-40 sm:text-sm"
        >
          <Check size={14} className="shrink-0" /> Confirm Signature
        </button>
      </div>
      {onCancel && (
        <button type="button" onClick={onCancel} className="text-sm font-semibold text-ink-500 hover:text-ink-700">
          Cancel
        </button>
      )}
    </div>
  );
}
