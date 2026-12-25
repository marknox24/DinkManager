import { useState } from 'react';
import { Square } from 'lucide-react';
import Modal from '../ui/Modal';
import ScoreEntry from './ScoreEntry';
import { useToast } from '../../context/ToastContext';
import { checkScores } from '../../utils/scoreEntry';
import { matchLevelLabel } from '../../data/playoffApi';
import { matchCodeSuffix } from '../../utils/teamTies';

// Finish on a live court card: the same large, name-beside-box score entry
// as Log score, instead of two tiny unlabelled boxes on the card.
export default function FinishMatchModal({ match, categoryName, onSave, onClose }) {
  const { pushToast } = useToast();
  const [scoreA, setScoreA] = useState('');
  const [scoreB, setScoreB] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    const { sA, sB, error } = checkScores(scoreA, scoreB);
    if (error) {
      pushToast(error, 'error');
      return;
    }
    setSaving(true);
    try {
      await onSave(sA, sB);
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={saving ? () => {} : onClose} title={`Finish match${matchCodeSuffix(match)}`} icon={Square} maxWidth="max-w-md">
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-brand-600">
            {categoryName}: {matchLevelLabel(match)}
          </p>
          <p className="text-xs text-ink-500">
            {match.court ? `Court ${match.court}` : 'Court —'}
            {match.umpire_name ? ` · ${match.umpire_name}` : ''}
          </p>
        </div>
        <ScoreEntry match={match} scoreA={scoreA} scoreB={scoreB} onChangeA={setScoreA} onChangeB={setScoreB} />
        <div className="flex items-center justify-end gap-2.5">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-full px-4 py-2 text-sm font-semibold text-ink-600 transition hover:bg-ink-100 disabled:opacity-50">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="rounded-full bg-ink-900 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-ink-800 active:scale-[0.97] disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save result'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
