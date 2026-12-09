// Score entry shared by Log score and Finish match. Scores are typed into
// plain text boxes (digits only, up to 2) rather than number inputs, so a
// scroll wheel or arrow key can't silently change a score.
export function cleanScore(value) {
  return String(value ?? '').replace(/\D/g, '').slice(0, 2);
}

// { sA, sB, error } — error is a message to show, or null when both scores
// are filled in, different (a match needs a winner) and the result can be saved.
export function checkScores(scoreA, scoreB) {
  if (scoreA === '' || scoreB === '') return { sA: null, sB: null, error: 'Enter a score for both sides.' };
  const sA = parseInt(scoreA, 10);
  const sB = parseInt(scoreB, 10);
  if (Number.isNaN(sA) || Number.isNaN(sB)) return { sA: null, sB: null, error: 'Enter a score for both sides.' };
  if (sA === sB) return { sA, sB, error: 'The scores are tied. A match needs a winner.' };
  return { sA, sB, error: null };
}
