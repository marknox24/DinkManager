import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { QrCode } from 'lucide-react';
import Logo from '../ui/Logo';

// Generated client-side (no third-party QR API call) so the check-in URL
// never leaves the browser just to render a code for it.
async function generateQr(url) {
  return QRCode.toDataURL(url, {
    width: 1200, // stays sharp at poster size
    margin: 1,
    color: { dark: '#211c4d', light: '#ffffff' }, // brand-950 on white — on-brand, dark enough to still scan reliably
  });
}

// Small always-visible chip on the Check-in page; clicking it opens the
// browser print dialog on a clean one-page poster (see the print-only block
// below) so the organizer can print and post it at the venue. Only the poster
// prints: index.css hides everything else while a [data-print-only] exists.
export default function EventCheckinQr({ eventName, categoryName, checkinUrl }) {
  const [qrDataUrl, setQrDataUrl] = useState(null);

  useEffect(() => {
    let cancelled = false;
    generateQr(checkinUrl).then((url) => {
      if (!cancelled) setQrDataUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [checkinUrl]);

  if (!qrDataUrl) return null;

  return (
    <>
      <button
        onClick={() => window.print()}
        title="Print check-in poster"
        className="print:hidden flex shrink-0 items-center gap-2 rounded-2xl border border-brand-100 bg-brand-50/60 px-3 py-2 text-left transition hover:bg-brand-50"
      >
        <img src={qrDataUrl} alt="Check-in QR code" className="h-11 w-11 rounded-md bg-white p-0.5" />
        <span className="leading-tight">
          <span className="flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wide text-brand-600">
            <QrCode size={10} /> Scan to check in
          </span>
          <span className="text-[9px] font-semibold text-brand-400">Tap to print</span>
        </span>
      </button>

      {/* Portal straight to <body>, beside the app, so the app can be hidden
          for printing without hiding the poster with it. */}
      {createPortal(
        <div data-print-only className="hidden print:flex print:min-h-screen print:w-full print:flex-col print:items-center print:justify-center print:gap-4 print:text-center">
          <Logo size={48} />
          <h1 className="line-clamp-2 font-display text-4xl font-bold text-ink-900">{eventName}</h1>
          {categoryName && <p className="text-lg text-ink-500">{categoryName}</p>}
          <p className="font-display text-5xl font-extrabold text-brand-700">Scan to check in</p>
          {/* As wide as the paper comfortably allows (about 6 in / 15 cm on
              short, A4 or long bond), and never so tall it spills onto a
              second page, e.g. when printed sideways. */}
          <img src={qrDataUrl} alt="Check-in QR code" className="aspect-square w-[min(6.25in,100%,62vh)]" />
          <p className="text-xl font-semibold text-ink-900">Open your phone camera and point it at the code.</p>
          <p className="max-w-full break-all text-sm text-ink-600">{checkinUrl}</p>
        </div>,
        document.body
      )}
    </>
  );
}
