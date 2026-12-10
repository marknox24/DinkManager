import { useEffect, useRef, useState } from 'react';
import { Bell, Loader2, PenLine, Smartphone } from 'lucide-react';
import Modal from '../ui/Modal';
import { getMatchSignature } from '../../data/umpirePhoneApi';

// The winner's signature for one phone-scored match.
export function SignatureModal({ result, onClose }) {
  const [sig, setSig] = useState(undefined); // undefined = loading, null = none
  useEffect(() => {
    let live = true;
    getMatchSignature(result.id)
      .then((s) => live && setSig(s))
      .catch(() => live && setSig(null));
    return () => {
      live = false;
    };
  }, [result.id]);

  return (
    <Modal open onClose={onClose} title="Signed result" icon={PenLine} maxWidth="max-w-md">
      <div className="flex flex-col gap-3">
        <div>
          <p className="text-sm font-bold text-ink-900">{result.title}</p>
          <p className="text-xs text-ink-500">{result.detail}</p>
        </div>
        {sig === undefined ? (
          <div className="flex justify-center py-10 text-ink-400">
            <Loader2 className="animate-spin" />
          </div>
        ) : sig ? (
          <>
            <img src={sig.signature_png} alt={`Signature of ${sig.signer_name}`} className="w-full rounded-xl border border-ink-100 bg-white" />
            <p className="text-xs text-ink-500">
              Signed by <b className="text-ink-800">{sig.signer_name}</b> (winner) at{' '}
              {new Date(sig.signed_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </p>
          </>
        ) : (
          <p className="rounded-xl bg-ink-50 px-3 py-4 text-center text-sm text-ink-500">No signature on file — the result may have been changed on an organizer device since.</p>
        )}
      </div>
    </Modal>
  );
}

// Results that came in from umpire phones, newest first, with an unread dot.
export default function UmpireResultsBell({ results, onOpen, onMarkRead }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const unread = results.filter((r) => !r.read).length;

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  if (results.length === 0) return null;
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => {
          setOpen((o) => !o);
          if (!open && unread) onMarkRead();
        }}
        className="press-scale relative flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-ink-700 shadow-sm ring-1 ring-ink-200 hover:bg-ink-50"
        aria-label={`Results from umpires, ${unread} new`}
      >
        <Bell size={13} /> Results from umpires
        {unread > 0 && <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-extrabold text-white">{unread}</span>}
      </button>
      {open && (
        <div className="absolute left-0 z-40 mt-2 w-80 sm:left-auto sm:right-0 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-xl">
          <ul className="max-h-96 divide-y divide-ink-100 overflow-y-auto">
            {results.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpen(r);
                  }}
                  className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-ink-50"
                >
                  <Smartphone size={14} className="mt-0.5 shrink-0 text-emerald-600" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-bold text-ink-900">{r.title}</span>
                    <span className="block text-[11px] text-ink-500">
                      {r.detail} · {new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] font-bold text-brand-600">View</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
