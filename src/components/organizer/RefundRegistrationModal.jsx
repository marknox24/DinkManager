import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import Modal from '../ui/Modal';
import FormField, { inputClass } from '../ui/FormField';
import { formatMoney, parseRefundAmount } from '../../utils/refunds';

// Marks a registration Refunded: the player is out of the category (their
// slot frees up) but the row and these details are kept in the Refunded tab.
export default function RefundRegistrationModal({ registration, category, onConfirm, onClose }) {
  const fee = Number(category?.fee_amount) || 0;
  const [amount, setAmount] = useState(fee > 0 ? String(fee) : '');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const parsed = parseRefundAmount(amount);
  const valid = parsed !== undefined;
  const names = `${registration.player_name}${registration.player2_name ? ` & ${registration.player2_name}` : ''}`;

  const confirm = async () => {
    if (!valid || saving) return;
    setSaving(true);
    try {
      await onConfirm({ amount: parsed, note: note.trim() || null });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Mark as refunded" icon={RotateCcw} maxWidth="max-w-md">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-ink-600">
          <strong className="text-ink-900">{names}</strong>
          {category?.name ? ` · ${category.name}` : ''}
          <br />
          They’ll be taken out of this category and their spot opens up. Their details stay in the <strong>Refunded</strong> tab.
        </p>

        <FormField label="Amount refunded" hint={fee > 0 ? `Fee: ${formatMoney(fee, category?.fee_currency)}` : 'Optional'}>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            className={inputClass}
            autoFocus
          />
          {!valid && <p className="mt-1 text-[11px] font-semibold text-rose-600">Enter an amount like 500 or 500.00.</p>}
        </FormField>

        <FormField label="Note" hint="Optional, only staff see this">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. GCash ref 1234, sent Dec 4" className={inputClass} />
        </FormField>

        <div className="mt-1 flex justify-end gap-2.5">
          <button onClick={onClose} className="rounded-full px-4 py-2 text-sm font-semibold text-ink-600 transition hover:bg-ink-100">
            Cancel
          </button>
          <button
            onClick={confirm}
            disabled={!valid || saving}
            className="rounded-full bg-ink-900 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-ink-800 disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Mark refunded'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
