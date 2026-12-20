import { useCallback, useRef } from 'react';
import { advanceSingleEliminationBracket } from '../data/bracketsApi';
import { umpireBracketsToAdvance } from '../utils/umpirePhone';
import { isKnockoutFormat } from '../utils/formats';

// Results signed on umpire phones complete the match on the server, but a
// knockout bracket's next match (Single or Double Elimination) is created by
// organizer screens.
// Pass the live-sync rows: every umpire-finished match this screen hasn't
// handled yet moves its bracket on — including ones that came in while no
// organizer screen was open. Resolves true when it advanced anything.
export function useUmpireResultAdvance(categories) {
  const done = useRef(new Set());
  return useCallback(
    async (rows) => {
      const knockout = new Set(categories.filter((c) => isKnockoutFormat(c.format)).map((c) => c.id));
      if (!knockout.size) return false;
      const { matchIds, bracketIds } = umpireBracketsToAdvance(rows, done.current, knockout);
      if (!matchIds.length) return false;
      matchIds.forEach((id) => done.current.add(id));
      await Promise.all(bracketIds.map((id) => advanceSingleEliminationBracket(id)));
      return true;
    },
    [categories]
  );
}
