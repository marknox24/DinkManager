import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, KeyRound, Loader2, PowerOff, RefreshCw, Smartphone } from 'lucide-react';
import Modal from '../ui/Modal';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { copyToClipboard } from '../../utils/clipboard';
import { getUmpireAccess, revokeUmpireAccess, umpireLinkUrl } from '../../data/umpirePhoneApi';

// An umpire's phone link: the umpire scans the QR code, types the PIN once,
// and the phone then receives the matches sent to them. No account needed.
export default function UmpireAccessModal({ umpire, onClose, onChanged }) {
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const [access, setAccess] = useState(null); // { token, pin, last_seen_at }
  const [qr, setQr] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async (reset) => {
    setBusy(true);
    try {
      const a = await getUmpireAccess(umpire.id, reset);
      setAccess(a);
      setQr(await QRCode.toDataURL(umpireLinkUrl(a.token), { width: 420, margin: 1, color: { dark: '#211c4d', light: '#ffffff' } }));
      onChanged?.();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened umpire
  }, [umpire.id]);

  const newLink = async () => {
    const ok = await confirm({
      title: 'Make a new link?',
      confirmLabel: 'New link',
      message: `Any phone using ${umpire.name}'s current link is signed out and needs the new QR code and PIN.`,
    });
    if (ok) load('link');
  };

  const turnOff = async () => {
    const ok = await confirm({
      title: `Turn off ${umpire.name}'s phone?`,
      confirmLabel: 'Turn off',
      message: 'Their phone is signed out and can no longer receive matches. You can make a new link later.',
    });
    if (!ok) return;
    try {
      await revokeUmpireAccess(umpire.id);
      onChanged?.();
      pushToast('Phone link turned off', 'success');
      onClose();
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const url = access ? umpireLinkUrl(access.token) : '';

  return (
    <Modal open onClose={onClose} title={`${umpire.name}'s phone`} icon={Smartphone} maxWidth="max-w-md">
      {!access ? (
        <div className="flex justify-center py-12 text-ink-400">
          <Loader2 className="animate-spin" />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <ol className="flex flex-col gap-1.5 text-sm text-ink-600">
            <li>
              <b className="text-ink-900">1.</b> {umpire.name} scans this code with their phone camera.
            </li>
            <li>
              <b className="text-ink-900">2.</b> They type the PIN below (only once).
            </li>
            <li>
              <b className="text-ink-900">3.</b> Matches you send them from <b>Start match</b> open on their phone.
            </li>
          </ol>

          <div className="flex flex-col items-center gap-3 rounded-2xl border border-ink-100 bg-ink-50/60 p-4">
            {qr ? <img src={qr} alt={`QR code for ${umpire.name}'s umpire link`} className="h-52 w-52 rounded-xl bg-white p-2" /> : <div className="h-52 w-52" />}
            <div className="text-center">
              <p className="text-[11px] font-bold uppercase tracking-wide text-ink-500">PIN</p>
              <p className="font-mono text-4xl font-black tracking-[0.3em] text-ink-900">{access.pin}</p>
            </div>
            <p className="text-xs text-ink-500">
              {access.last_seen_at ? `Phone last connected ${new Date(access.last_seen_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Not opened on a phone yet'}
            </p>
          </div>

          <div className="flex gap-2">
            <input readOnly value={url} className="min-w-0 flex-1 rounded-xl border border-ink-200 bg-white px-3 py-2 text-xs text-ink-600" onFocus={(e) => e.target.select()} />
            <button
              type="button"
              onClick={async () => {
                await copyToClipboard(`${url}\nPIN: ${access.pin}`);
                pushToast('Link and PIN copied', 'success');
              }}
              className="press-scale flex shrink-0 items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-sm font-bold text-white"
            >
              <Copy size={14} /> Copy
            </button>
          </div>

          <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-3">
            <button type="button" disabled={busy} onClick={() => load('pin')} className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-50">
              <KeyRound size={12} /> New PIN
            </button>
            <button type="button" disabled={busy} onClick={newLink} className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-50">
              <RefreshCw size={12} /> New link
            </button>
            <button type="button" disabled={busy} onClick={turnOff} className="ml-auto flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-rose-600 ring-1 ring-rose-100 hover:bg-rose-50 disabled:opacity-50">
              <PowerOff size={12} /> Turn off
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
